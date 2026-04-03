import { chromium } from 'playwright-extra'
import StealthPlugin from 'puppeteer-extra-plugin-stealth'
import { createClient } from '@supabase/supabase-js'
import TelegramBot from 'node-telegram-bot-api'
import cron from 'node-cron'
import { readFileSync } from 'fs'
import 'dotenv/config'

chromium.use(StealthPlugin())

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY, {
  auth: { persistSession: false },
  global: {
    fetch: (...args) => fetch(...args).catch(err => {
      if (err.message.includes('fetch failed')) {
        console.log('🔄 Retrying fetch due to Node v22 issue...')
        return fetch(...args)
      }
      throw err
    })
  }
})
// Globale Telegram bot als fallback
const globalBot = process.env.TELEGRAM_TOKEN ? new TelegramBot(process.env.TELEGRAM_TOKEN) : null

import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
const __dirname = dirname(fileURLToPath(import.meta.url))
const CONFIG_PATH = join(__dirname, 'config.json')

// Fallback: lees config.json als DB geen filters heeft
function leesConfig() {
  try { return JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) } catch { return { filters: [], maxConcurrent: 4 } }
}

// Haal filters op uit de database (multi-tenant)
async function haalFiltersUitDB() {
  try {
    const { data, error } = await supabase
      .from('v_scraper_filters')
      .select('*')

    if (error || !data || data.length === 0) {
      console.log('  ℹ️ Geen DB-filters gevonden, fallback naar config.json')
      return null
    }
    return data
  } catch {
    return null
  }
}

// Groepeer filters per merk+model (voorkom dubbele scrapes)
function groepeerFilters(dbFilters) {
  const map = new Map()
  for (const f of dbFilters) {
    const key = `${(f.merk || '').toLowerCase()}|${(f.model || '').toLowerCase()}`
    if (!map.has(key)) {
      map.set(key, {
        merk: f.merk,
        model: f.model,
        // Neem de breedste filter-waarden
        brandstof: f.brandstof,
        transmissie: f.transmissie,
        prijsMin: f.prijs_min,
        prijsMax: f.prijs_max,
        jaarMin: f.jaar_min,
        kmMax: f.km_max,
        users: [] // Wie moet notificatie krijgen
      })
    }
    const group = map.get(key)
    // Verbreed de filter naar de maximale range
    if (f.prijs_min && (!group.prijsMin || f.prijs_min < group.prijsMin)) group.prijsMin = f.prijs_min
    if (f.prijs_max && (!group.prijsMax || f.prijs_max > group.prijsMax)) group.prijsMax = f.prijs_max
    if (f.jaar_min && (!group.jaarMin || f.jaar_min < group.jaarMin)) group.jaarMin = f.jaar_min
    if (f.km_max && (!group.kmMax || f.km_max > group.kmMax)) group.kmMax = f.km_max
    // Voeg user toe aan notificatie-lijst
    group.users.push({
      user_id: f.user_id,
      telegram_token: f.telegram_token,
      telegram_chat_id: f.telegram_chat_id,
      filter: f // Originele filter voor matching
    })
  }
  return [...map.values()]
}

async function haalMarktplaatsIdsOp() {
  try {
    const { data, error } = await supabase
      .from('marktplaats_ids')
      .select('data')
      .eq('id', 1)
      .single()
      
    if (error || !data || !data.data) {
      console.warn('  ⚠️ Marktplaats IDs niet gevonden in Supabase tabel — start discovery-script via dashboard')
      return { merken: {}, brandstof: {} }
    }
    return data.data
  } catch {
    return { merken: {}, brandstof: {} }
  }
}

// ── Helpers ──────────────── Hoofdmodules ──────────────────────────────
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

function wacht(ms) {
  return new Promise(r => setTimeout(r, ms))
}

function randomDelay(min = 1500, max = 3500) {
  return wacht(min + Math.random() * (max - min))
}

// ── Concurrency Pool ──────────────────────────────────────────
// Runs up to `maxConcurrent` async tasks at once

async function runPool(taken, maxConcurrent = 4) {
  const resultaten = []
  let index = 0

  async function volgende() {
    while (index < taken.length) {
      const i = index++
      try {
        resultaten[i] = await taken[i]()
      } catch (e) {
        console.error(`  Pool taak ${i} fout:`, e.message)
        resultaten[i] = []
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(maxConcurrent, taken.length) },
    () => volgende()
  )
  await Promise.all(workers)
  return resultaten
}

// ── Telegram ──────────────────────────────────────────────────

function htmlEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function normalize(str) {
  return (str || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, '-')
}

async function checkBlokkade(page, platform) {
  const content = await page.content().then(c => c.toLowerCase())
  const detectieStrings = [
    'access denied', 'blocked', 'ben je een robot', 'captcha', 
    'hcaptcha', 'turnstile', 'robot check', 'onderhoud', 'distil'
  ]
  const isGeblokkeerd = detectieStrings.some(s => content.includes(s))
  
  if (isGeblokkeerd) {
    const pad = `/tmp/${platform}-blokkade.png`
    await page.screenshot({ path: pad })
    console.error(`  🚨 [${platform}] Mogelijke blokkade gedetecteerd! Screenshot: ${pad}`)
  }
  return isGeblokkeerd
}

async function voegAdBlockerToe(page) {
  const adDomains = [
    'google-analytics.com', 'googletagmanager.com', 'googleadservices.com', 'doubleclick.net',
    'facebook.com', 'facebook.net', 'connect.facebook.net', 'adservice.google.com',
    'taboola.com', 'criteo.com', 'adnxs.com', 'smartadserver.com', 'rubiconproject.com',
    'pubmatic.com', 'openx.net', 'casalemedia.com', 'outbrain.com', 'hotjar.com',
    'mouseflow.com', 'inspectlet.com', 'clarity.ms', 'amazon-adsystem.com',
    'ads-twitter.com', 'ads-linkedin.com', 'bingads.microsoft.com'
  ]

  await page.route('**/*', (route) => {
    const url = route.request().url()
    const type = route.request().resourceType()

    // Blokkeer ad-domeinen
    if (adDomains.some(domain => url.includes(domain))) {
      return route.abort()
    }

    // Blokkeer zware, niet-essentiële resources (Houd images aan op verzoek!)
    if (type === 'font' || type === 'media') {
      return route.abort()
    }

    route.continue()
  })
}

async function haalExtraStatsMarktplaats(browser, url) {
  const page = await browser.newPage()
  await voegAdBlockerToe(page)
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    
    // Wacht kort tot de stats container er is
    await page.waitForSelector('.Report-stats', { timeout: 5000 }).catch(() => {})

    const stats = await page.evaluate(() => {
      const statsMap = {}
      
      const items = Array.from(document.querySelectorAll('.Report-stat'))
      items.forEach(item => {
        const icon = item.querySelector('i')?.className || ''
        const label = item.querySelector('.Report-label')
        if (!label) return
        
        const text = label.innerText.trim()
        const lowerText = text.toLowerCase()
        const number = text.replace(/[^\d]/g, '')

        // Check op icoon-klassen OF tekst-inhoud
        if (icon.includes('EyeOpen') || lowerText.includes('bekeken')) {
          statsMap.bekeken = (number || '0') + 'x'
        } else if (icon.includes('Heart') || lowerText.includes('bewaard')) {
          statsMap.bewaard = (number || '0') + 'x'
        } else if (icon.includes('Calendar') || lowerText.includes('sinds')) {
          statsMap.sinds = text.replace(/sinds/i, '').trim()
        }
      })

      // 1. Probeer direct uit Marktplaats config objecten (Meest betrouwbaar!)
      if (window.__CONFIG__?.listing?.licensePlate) {
        statsMap.kenteken = window.__CONFIG__.listing.licensePlate.toUpperCase()
      } else if (window.CAS?.listing?.licensePlate) {
        statsMap.kenteken = window.CAS.listing.licensePlate.toUpperCase()
      }

      // 2. Fallback: Scan alle attributes (tabs, modals, tables)
      if (!statsMap.kenteken) {
        const attrItems = Array.from(document.querySelectorAll('[class*="item"], [class*="Attribute"], tr'))
        attrItems.forEach(item => {
          const text = item.innerText.toLowerCase()
          if (text.includes('kenteken')) {
            const val = item.querySelector('[class*="Value"], [class*="attributeValue"], td:last-child')?.innerText 
                       || text.replace(/kenteken/i, '').replace(/[:\n\r]/g, '').trim()
            if (val && val.length >= 6 && val.length <= 11) statsMap.kenteken = val.trim().toUpperCase()
          }
        })
      }

      // 3. RegEx fallback op de hele pagina (Geraffineerd NL patroon)
      if (!statsMap.kenteken) {
        const bodyText = document.body.innerText
        const nlPlateRegex = /\b([A-Z0-9]{2}-[A-Z0-9]{2,3}-[A-Z0-9]{1,2}|[A-Z0-9]{1,2}-[A-Z0-9]{2,3}-[A-Z0-9]{2})\b/
        const kMatch = bodyText.match(nlPlateRegex)
        if (kMatch) statsMap.kenteken = kMatch[0].toUpperCase()
      }

      // Fallback voor datum als 'sinds' nog leeg is
      if (!statsMap.sinds) {
        statsMap.sinds = document.querySelector('.hz-Listing-date')?.innerText || ''
      }

      // ── Brandstof & Transmissie ──────────────────────────────
      // Methode 1: Uit __CONFIG__ carAttributes (meest betrouwbaar!)
      const cfg = window.__CONFIG__?.listing || window.CAS?.listing
      if (cfg?.carAttributes?.groupedWithIcons) {
        const groups = cfg.carAttributes.groupedWithIcons
        for (const group of groups) {
          for (const attr of (group.attributes || [])) {
            if (attr.key === 'fuel' && attr.value) statsMap.brandstof = attr.value
            if (attr.key === 'transmission' && attr.value) statsMap.transmissie = attr.value
          }
        }
      }

      // Methode 2: Body text regex fallback
      if (!statsMap.brandstof) {
        const bodyText = document.body.innerText
        const fuelMatch = bodyText.match(/Brandstof[\s\n:]*(Benzine|Diesel|Hybride|Elektrisch|LPG|CNG)/i)
        if (fuelMatch) statsMap.brandstof = fuelMatch[1]
      }
      if (!statsMap.transmissie) {
        const bodyText = document.body.innerText
        const transMatch = bodyText.match(/Transmissie[\s\n:]*(Automaat|Handgeschakeld|CVT|Semi-automaat)/i)
        if (transMatch) statsMap.transmissie = transMatch[1]
      }

      return statsMap
    })
    return stats
  } catch (e) {
    return { bekeken: null, bewaard: null, sinds: null }
  } finally {
    await page.close()
  }
}

async function haalExtraStatsAutoscout(browser, url) {
  const page = await browser.newPage()
  await voegAdBlockerToe(page)
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 })
    return await page.evaluate(() => {
      const nextData = window.__NEXT_DATA__
      const details = nextData?.props?.pageProps?.listingDetails
      if (!details) return null

      // 1. Interacties (Views & Hearts) - Probeer meerdere paden
      const stats = details.dpvStatistics || details.interaction || {}
      const bekeken = stats.interaction ?? stats.views ?? 0
      const bewaard = stats.favorites ?? stats.hearts ?? 0

      // 2. Technische data - Probeer meerdere paden (vehicle vs trackingParams)
      const vehicle = details.vehicle || {}
      const tracking = details.trackingParams || {}

      const transmissie = vehicle.transmissionType 
        || tracking.classified_transmission 
        || (document.body.innerText.includes('Automaat') ? 'Automaat' : null)
        
      const brandstof = vehicle.fuelType 
        || tracking.classified_fuel_type 
        || (document.body.innerText.includes('Benzine') ? 'Benzine' : null)

      const kenteken = vehicle.licensePlate 
        || (document.body.innerText.match(/[0-9]{1,2}-[A-Z]{2,3}-[0-9]{1,2}/)?.[0]) 
        || null

      // 3. Bouwjaar fallback (Zoek naar 4 opeenvolgende cijfers: YYYY)
      const yearRaw = vehicle.firstRegistrationDate || tracking.classified_first_registration || ''
      const yearMatch = yearRaw.match(/\d{4}/)
      const bouwjaar = yearMatch ? parseInt(yearMatch[0]) : null

      // 4. Datum
      let sinds = null
      const timestamp = details.createdTimestampWithOffset || details.publishedDate
      if (timestamp) {
        const date = new Date(timestamp)
        sinds = date.toLocaleDateString('nl-NL', { day: '2-digit', month: 'short', year: '2-digit' }).replace('.', '')
      }

      return {
        bekeken: bekeken > 0 ? `${bekeken}x` : '0x',
        bewaard: bewaard > 0 ? `${bewaard}x` : '0x',
        transmissie,
        brandstof,
        kenteken,
        bouwjaar: bouwjaar ? parseInt(bouwjaar) : null,
        sinds
      }
    })
  } catch (e) {
    return null
  } finally {
    await page.close()
  }
}

/** 🌐 KentekenCheck.nl Reverse Engineered Parser 🇳🇱 **/
async function haalKentekenCheck(kenteken) {
  return null
}

function bouwBericht(ad) {
  const titel = htmlEscape(ad.titel ?? 'Nieuwe advertentie').slice(0, 100)
  const prijs = ad.prijs?.toLocaleString('nl-NL') ?? '?'
  const bouwjaar = ad.bouwjaar ?? '?'
  const km = ad.kilometerstand?.toLocaleString('nl-NL') ?? '?'
  const url = ad.url ?? '#'
  
  let platform = '?'
  if (ad.platform === 'marktplaats') platform = 'MP'
  else if (ad.platform === 'autoscout24-nl') platform = 'AS NL'
  else if (ad.platform === 'autoscout24-de') platform = 'AS DE'
  else platform = ad.platform?.toUpperCase() || '?'

  const transFuel = `⚙️ ${ad.transmissie ?? '?'}  •  ⛽ ${ad.brandstof ?? '?'}`
  const sStr = ad.sinds ? (ad.sinds.toLowerCase().includes('sinds') ? ad.sinds : `Sinds ${ad.sinds}`) : ''
  
  const statsRow = [
    ad.bekeken ? `👁️ ${ad.bekeken}` : '',
    ad.bewaard ? `❤️ ${ad.bewaard}` : '',
    sStr ? `📅 ${sStr}` : ''
  ].filter(Boolean).join('  •  ')

  const bericht = [
    `🚗 <b>${platform} • ${titel}</b>`,
    `💰 <b>€ ${prijs}</b>`,
    `🗓️ ${bouwjaar}  •  🛣️ ${km} km`,
    transFuel,
    statsRow ? `📊 ${statsRow}` : ''
  ].filter(Boolean).join('\n')

  const inline_keyboard = [[
    { text: '🔗 Advertentie', url: url }
  ]]

  if (ad.kenteken) {
    const cleanK = ad.kenteken.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()
    inline_keyboard[0].push({ 
      text: `🔍 Check ${ad.kenteken}`, 
      url: `https://www.kentekencheck.nl/kenteken/${cleanK}` 
    })
  }

  return { bericht, inline_keyboard }
}

// Stuur Telegram naar een specifieke user
async function stuurBerichtNaarUser(ad, telegramToken, telegramChatId) {
  const { bericht, inline_keyboard } = bouwBericht(ad)
  const options = { parse_mode: 'HTML', reply_markup: { inline_keyboard } }

  try {
    const bot = new TelegramBot(telegramToken, { polling: false })
    if (ad.thumbnail_url) {
      await bot.sendPhoto(telegramChatId, ad.thumbnail_url, { ...options, caption: bericht })
    } else {
      await bot.sendMessage(telegramChatId, bericht, options)
    }
  } catch (e) {
    console.error(`  ❌ Telegram verzendfout:`, e.message)
    try {
      const bot = new TelegramBot(telegramToken, { polling: false })
      await bot.sendMessage(telegramChatId, bericht, options)
    } catch { }
  }
}

// Stuur bericht naar de globale bot (fallback / single-tenant)
async function stuurBericht(ad) {
  if (!globalBot || !process.env.TELEGRAM_CHAT_ID) return
  const { bericht, inline_keyboard } = bouwBericht(ad)
  const options = { parse_mode: 'HTML', reply_markup: { inline_keyboard } }

  try {
    if (ad.thumbnail_url) {
      await globalBot.sendPhoto(process.env.TELEGRAM_CHAT_ID, ad.thumbnail_url, { ...options, caption: bericht })
    } else {
      await globalBot.sendMessage(process.env.TELEGRAM_CHAT_ID, bericht, options)
    }
  } catch (e) {
    console.error(`  ❌ Telegram verzendfout:`, e.message)
    if (ad.thumbnail_url) {
      globalBot.sendMessage(process.env.TELEGRAM_CHAT_ID, bericht, options).catch(() => {})
    }
  }
}

// ── Supabase opslaan ──────────────────────────────────────────

async function slaOp(advertenties, isMultiTenant = false) {
  let nieuw = 0
  const browser = await chromium.launch({ headless: true })
  
  try {
    // Verzamel unieke ads voor deep scrape (voorkom dubbele page visits)
    const deepScrapeCache = new Map()

    const teScrapen = []
    for (const ad of advertenties) {
      const users = ad._users || []
      const cacheKey = `${ad.platform}|${ad.externe_id}`

      if (isMultiTenant && users.length > 0) {
        // Filter users before checking DB based on their site toggle settings for THIS platform
        const validUsers = users.filter(u => {
          if (!u.filter) return true
          const p = ad.platform || ''
          if (p.includes('marktplaats') && u.filter.site_marktplaats === false) return false
          if (p.includes('autoscout24-nl') && u.filter.site_autoscout_nl === false) return false
          if (p.includes('autoscout24-de') && u.filter.site_autoscout_de === false) return false
          if (p.includes('gaspedaal') && u.filter.site_gaspedaal === false) return false
          if (p.includes('mobile-de') && u.filter.site_mobile_de === false) return false
          return true
        })

        // Multi-tenant: check per user of de ad al bestaat
        for (const u of validUsers) {
          const { data: bestaand } = await supabase
            .from('advertenties')
            .select('externe_id')
            .eq('user_id', u.user_id)
            .eq('externe_id', ad.externe_id)
            .eq('platform', ad.platform)
            .maybeSingle()

          if (!bestaand) {
            teScrapen.push({ ...ad, _targetUser: u, _cacheKey: cacheKey })
          }
        }
      } else {
        // Single-tenant: geen user_id check
        const { data: bestaand } = await supabase
          .from('advertenties')
          .select('externe_id')
          .eq('externe_id', ad.externe_id)
          .eq('platform', ad.platform)
          .maybeSingle()

        if (!bestaand) teScrapen.push({ ...ad, _targetUser: null, _cacheKey: cacheKey })
      }
    }

    if (teScrapen.length === 0) return 0
    console.log(`  📊 Deep Scrape: ${teScrapen.length} nieuwe ads verwerken (3 parallel)...`)

    const taken = teScrapen.map(ad => async () => {
      // Deep scrape (cache om dezelfde URL niet 2x te bezoeken)
      let extra = {}
      if (deepScrapeCache.has(ad._cacheKey)) {
        extra = deepScrapeCache.get(ad._cacheKey)
      } else {
        const plt = ad.platform?.toLowerCase() || ''
        if (plt.includes('marktplaats')) {
          extra = await haalExtraStatsMarktplaats(browser, ad.url)
        } else if (plt.includes('autoscout')) {
          extra = await haalExtraStatsAutoscout(browser, ad.url)
        } else if (plt.includes('gaspedaal')) {
          extra = await haalExtraStatsGaspedaal(browser, ad.url)
        }
        deepScrapeCache.set(ad._cacheKey, extra)
      }

      const verwerkt = { ...ad, ...extra }
      delete verwerkt.isNieuw
      delete verwerkt._users
      delete verwerkt._targetUser
      delete verwerkt._cacheKey

      // Voeg user_id toe als multi-tenant
      if (ad._targetUser) {
        verwerkt.user_id = ad._targetUser.user_id
      }

      const { data, error } = await supabase
        .from('advertenties')
        .insert(verwerkt)
        .select()
        .single()

      if (error) {
        if (error.code !== '23505') console.error('  DB fout:', error.message)
      } else {
        const berichtData = { ...verwerkt }
        for (const [k, v] of Object.entries(data || {})) {
          if (v !== null && v !== undefined) berichtData[k] = v
        }

        // Telegram: per-user of globaal
        if (ad._targetUser?.telegram_token && ad._targetUser?.telegram_chat_id) {
          await stuurBerichtNaarUser(berichtData, ad._targetUser.telegram_token, ad._targetUser.telegram_chat_id)
        } else {
          await stuurBericht(berichtData)
        }
        nieuw++
      }
    })

    await runPool(taken, 3)

  } catch (e) {
    console.error('  Error in slaOp:', e.message)
  } finally {
    await browser.close()
  }
  
  return nieuw
}

// ── Marktplaats ───────────────────────────────────────────────

async function scrapeMarktplaats(filter) {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  })
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    locale: 'nl-NL',
    viewport: { width: 1280, height: 800 }
  })
  const page = await ctx.newPage()
  await voegAdBlockerToe(page)

  // Marktplaats IDs laden voor model + brandstof filtering
  const mpIds = await haalMarktplaatsIdsOp()
  const merk = normalize(filter.merk)
  const model = normalize(filter.model)
  const brandstof = normalize(filter.brandstof)
  const transmissie = normalize(filter.transmissie)

  const merkModellen = mpIds.merken?.[merk] ?? {}

  // Bouw /f/ path met model + brandstof (Transmissie gaat in de hash!)
  let fPath = ''
  if (model && merkModellen[model]) {
    const names = [model]
    const ids = [merkModellen[model]]

    if (brandstof && mpIds.brandstof?.[brandstof]) {
      names.push(brandstof)
      ids.push(mpIds.brandstof[brandstof])
    }
    fPath = `/f/${names.join('+')}/${ids.join('+')}/`
  }

  // Marktplaats filters in de hash (#f:ID1,ID2|OtherKey:Value)
  const mpFilters = []
  if (transmissie && mpIds.transmissie?.[transmissie]) {
    mpFilters.push(mpIds.transmissie[transmissie])
  }

  const hashParts = []
  if (mpFilters.length > 0) {
    hashParts.push(`f:${mpFilters.join(',')}`)
  }
  if (filter.prijsMin) hashParts.push(`PriceCentsFrom:${filter.prijsMin * 100}`)
  if (filter.prijsMax) hashParts.push(`PriceCentsTo:${filter.prijsMax * 100}`)
  if (filter.jaarMin) hashParts.push(`constructionYearFrom:${filter.jaarMin}`)
  if (filter.kmMax) hashParts.push(`mileageTo:${+filter.kmMax + 1}`)
  
  hashParts.push(`sortBy:SORT_INDEX`)
  hashParts.push(`sortOrder:DECREASING`)

  const url = `https://www.marktplaats.nl/l/auto-s/${merk}${fPath || '/'}#${hashParts.join('|')}`

  console.log(`  🔗 Marktplaats URL: ${url}`)

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await randomDelay()

    // Cookie-banner wegklikken als die er is
    await page.click('[id*="accept"], [class*="accept"], [data-testid*="accept"]')
      .catch(() => { }) // geen probleem als er geen banner is
    await randomDelay(500, 1500)
    
    // Scrollen om lazy-load images te activeren
    await page.evaluate(() => window.scrollBy(0, 1000))
    await randomDelay(800, 1500)
    await page.evaluate(() => window.scrollBy(0, 1500))
    await randomDelay(800, 1500)

    // Wacht tot listings geladen zijn
    await page.waitForSelector('.hz-Listing', { timeout: 15000 })
      .catch(async () => {
        const blok = await checkBlokkade(page, 'Marktplaats')
        if (!blok) console.warn('  Marktplaats: geen advertenties gevonden op de pagina.')
      })

    return await page.evaluate(f => {
      const kaarten = document.querySelectorAll('.hz-Listing')
      return Array.from(kaarten).slice(0, 80).map(k => {
        const link = k.querySelector('a.hz-Listing-coverLink, a[href*="/v/auto"]')
        const href = link?.getAttribute('href') ?? ''
        const titel = k.querySelector('h3.hz-Listing-title, h3')?.textContent?.trim()
        const prijs = k.querySelector('.hz-Listing-price, [class*="price"]')?.textContent
        const img = k.querySelector('img')?.src

        // Bouwjaar, Kilometerstand en Transmissie
        const attributes = Array.from(k.querySelectorAll('.hz-Attribute'))
        let bouwjaar = null, km = null, trans = null
        attributes.forEach(attr => {
          if (attr.querySelector('.hz-SvgIconCarConstructionYear')) {
            bouwjaar = parseInt(attr.textContent.replace(/\D/g, '').slice(0, 4)) || null
          }
          if (attr.querySelector('.hz-SvgIconCarMileage')) {
            km = parseInt(attr.textContent.replace(/\D/g, '')) || null
          }
          if (attr.querySelector('.hz-SvgIconCarTransmission')) {
            trans = attr.textContent.trim()
          }
        })

        return {
          platform: 'marktplaats',
          externe_id: href.split('/').filter(Boolean).pop()?.split('-')[0]?.replace(/\D/g, '') ?? null,
          url: href.startsWith('http') ? href : 'https://www.marktplaats.nl' + href,
          titel: titel?.slice(0, 200) ?? null,
          prijs: prijs ? parseInt(prijs.replace(/\D/g, '')) || null : null,
          bouwjaar,
          kilometerstand: km,
          merk: f.merk,
          model: f.model,
          brandstof: f.brandstof,
          transmissie: trans || f.transmissie,
          thumbnail_url: img ?? null
        }
      }).filter(a => a.externe_id && a.url.includes('/v/auto'))
    }, { ...filter, merk, model })

  } catch (e) {
    console.error('  Marktplaats fout:', e.message)
    return []
  } finally {
    await browser.close()
  }
}

// ── AutoScout24 (NL + DE) ─────────────────────────────────────

async function scrapeAutoscout(filter, land = 'nl') {
  const label = `AutoScout24.${land}`
  console.log(`  🌐 ${label}: starten...`)

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled']
  })
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    locale: land === 'de' ? 'de-DE' : 'nl-NL',
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders: {
      'Accept-Language': land === 'de' ? 'de-DE,de;q=0.9' : 'nl-NL,nl;q=0.9',
    }
  })
  const page = await ctx.newPage()
  await voegAdBlockerToe(page)

  const merk = normalize(filter.merk)
  const model = normalize(filter.model)

  const asPath = merk ? (model ? `${merk}/${model}` : merk) : ''
  let asQuery = 'sort=age&desc=1'
  if (filter.prijsMin) asQuery += `&pricefrom=${filter.prijsMin}`
  if (filter.prijsMax) asQuery += `&priceto=${filter.prijsMax}`
  if (filter.jaarMin) asQuery += `&fregfrom=${filter.jaarMin}`
  if (filter.kmMax) asQuery += `&kmto=${filter.kmMax}`

  const url = `https://www.autoscout24.${land}/lst/${asPath}?${asQuery}`

  console.log(`  🔗 ${label}: ${url}`)

  try {
    // Navigeer naar de pagina
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
    console.log(`  📄 ${label}: pagina geladen, wacht op content...`)
    await randomDelay(2000, 5000)

    // Cookie-banner wegklikken — meerdere pogingen met verschillende selectors
    const cookieSelectors = [
      '#onetrust-accept-btn-handler',
      '[data-testid="consent-accept"]',
      'button[class*="consent"]',
      '[class*="CookieConsent"] button',
      'button[id*="accept"]',
      '[class*="optanon"] button',
      'button:has-text("Alles accepteren")',
      'button:has-text("Alle akzeptieren")',
      'button:has-text("Akkoord")',
      'button:has-text("Accept")',
    ]

    for (const sel of cookieSelectors) {
      try {
        const btn = await page.$(sel)
        if (btn) {
          await btn.click()
          console.log(`  🍪 ${label}: cookie-banner gesloten via ${sel}`)
          await randomDelay(1000, 2000)
          break
        }
      } catch { /* probeer volgende */ }
    }

    // Wacht even na cookie accept
    await randomDelay(1500, 3000)

    // Probeer meerdere selectors voor listing-cards
    const listingSelectors = [
      'article[data-testid="list-item"]',
      'article[data-guid]',
      '[class*="ListItem_wrapper"]',
      'a[data-testid="listing-link"]',
      '.cl-list-element',
    ]

    let gevondenSelector = null
    for (const sel of listingSelectors) {
      try {
        const el = await page.waitForSelector(sel, { timeout: 5000 })
        if (el) {
          gevondenSelector = sel
          console.log(`  ✅ ${label}: listings gevonden via '${sel}'`)
          break
        }
      } catch { /* probeer volgende */ }
    }

    if (!gevondenSelector) {
      // Debug: log de pagina-inhoud om te zien wat er mis gaat
      const pageTitle = await page.title()
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 500) ?? '')
      console.warn(`  ⚠️ ${label}: GEEN listings gevonden!`)
      console.warn(`  📋 Paginatitel: "${pageTitle}"`)
      console.warn(`  📋 Body (eerste 500 chars): ${bodyText.slice(0, 300)}`)

      // Sla screenshot op voor debugging
      try {
        await page.screenshot({ path: `/tmp/autoscout-${land}-debug.png`, fullPage: false })
        console.warn(`  📸 ${label}: debug screenshot opgeslagen in /tmp/autoscout-${land}-debug.png`)
      } catch { }

      return []
    }

    // Scrollen om lazy-loaded items te triggeren
    await page.evaluate(() => window.scrollBy(0, 1200))
    await randomDelay(1000, 2000)
    await page.evaluate(() => window.scrollBy(0, 1200))
    await randomDelay(1000, 2000)
    await page.evaluate(() => window.scrollBy(0, 1200))
    await randomDelay(1000, 2000)

    const resultaten = await page.evaluate(params => {
      // Probeer meerdere selectors
      let kaarten = document.querySelectorAll('article[data-testid="list-item"]')
      if (!kaarten.length) kaarten = document.querySelectorAll('article[data-guid]')
      if (!kaarten.length) kaarten = document.querySelectorAll('[class*="ListItem_wrapper"]')

      return Array.from(kaarten).slice(0, 80).map(k => {
        // Pak de link — zoek breed
        const link = k.querySelector(
          'a[href*="/aanbod/"], a[href*="/angebote/"], a[href*="/lst/"], a[data-testid="listing-link"]'
        ) ?? k.querySelector('a[href*="autoscout24"]') ?? k.querySelector('a[href]')
        const href = link?.getAttribute('href') ?? ''

        const titel = (k.querySelector('h2') ?? k.querySelector('h3') ?? k.querySelector('[class*="Title"]'))?.textContent?.trim()
        const prijs = (k.querySelector(
          '[data-testid="regular-price"], p[class*="Price"], [class*="price"], [class*="CurrentPrice"]'
        ))?.textContent
        const img = (k.querySelector(
          'img[data-testid="list-item-image"], picture img, img[class*="Image"]'
        ))?.src

        // Bouwjaar en kilometerstand
        const bouwjaarEl = k.querySelector('[data-testid="VehicleDetails-calendar"]')
        const kmEl = k.querySelector('[data-testid="VehicleDetails-mileage_odometer"]')
        
        // AutoScout gebruikt vaak MM/YYYY — we pakken de laatste 4 cijfers
        const bouwjaarText = bouwjaarEl?.textContent ?? ''
        const bouwjaarMatch = bouwjaarText.match(/\d{4}/)
        const bouwjaar = bouwjaarMatch ? parseInt(bouwjaarMatch[0]) : null

        const kmText = kmEl?.textContent ?? ''
        const km = kmText ? parseInt(kmText.replace(/\D/g, '')) || null : null

        // ID extraheren — meerdere methodes
        const id = href.match(/\/(\d{5,})\/?/)?.[1]
          ?? k.getAttribute('data-guid')
          ?? k.getAttribute('id')?.replace(/\D/g, '')
          ?? null

        return {
          platform: `autoscout24-${params.land}`,
          externe_id: id,
          url: href.startsWith('http') ? href : `https://www.autoscout24.${params.land}${href}`,
          titel: titel?.slice(0, 200) ?? null,
          prijs: prijs ? parseInt(prijs.replace(/[^\d]/g, '')) || null : null,
          bouwjaar,
          kilometerstand: km,
          merk: params.merk,
          model: params.model,
          brandstof: params.brandstof,
          transmissie: params.transmissie,
          thumbnail_url: img ?? null
        }
      }).filter(a => {
        // Filter: moet een ID hebben en een geldige URL
        if (!a.externe_id) return false
        if (!a.url || a.url.length < 20) return false
        // Filter reclame/dealer links uit maar wees niet te streng
        if (a.url.includes('/dealer/') && !a.url.includes('/aanbod/') && !a.url.includes('/angebote/')) return false
        return true
      })
    }, { land, merk: filter.merk, model: filter.model, brandstof: filter.brandstof, transmissie: filter.transmissie })

    console.log(`  📦 ${label}: ${resultaten.length} advertenties gevonden`)
    return resultaten

  } catch (e) {
    console.error(`  ❌ ${label} fout:`, e.message)
    // Debug screenshot bij fout
    try {
      await page.screenshot({ path: `/tmp/autoscout-${land}-error.png`, fullPage: false })
      console.error(`  📸 ${label}: error screenshot opgeslagen in /tmp/autoscout-${land}-error.png`)
    } catch { }
    return []
  } finally {
    await browser.close()
  }
}

// ── Mobile.de scraper (met VAT filter) ────────────────────────
const MOBILE_DE_MERKEN = {
  'alfa-romeo': 900, 'audi': 1900, 'bmw': 3500, 'chevrolet': 5600,
  'citroen': 6600, 'cupra': 6700, 'dacia': 6800, 'ds': 7200,
  'fiat': 8800, 'ford': 9000, 'honda': 11600, 'hyundai': 11800,
  'jaguar': 12400, 'jeep': 12600, 'kia': 13200, 'lamborghini': 13500,
  'land-rover': 13900, 'lexus': 14200, 'maserati': 14800,
  'mazda': 15200, 'mercedes-benz': 17200, 'mg': 58955, 'mini': 17500,
  'mitsubishi': 18200, 'nissan': 18700, 'opel': 19000, 'peugeot': 19300,
  'polestar': 42413, 'porsche': 19500, 'renault': 20700, 'seat': 22500,
  'skoda': 22900, 'smart': 23100, 'subaru': 23600, 'suzuki': 23800,
  'tesla': 41037, 'toyota': 24100, 'volkswagen': 25200, 'volvo': 25100
}

const MOBILE_DE_MODELLEN = {
  'bmw': { '1-serie': 12, '2-serie': 46, '3-serie': 21, '4-serie': 47, '5-serie': 22, 'x1': 34, 'x3': 27, 'x5': 28, 'ix': 52, 'i4': 51 },
  'mercedes-benz': { 'a-klasse': 2, 'b-klasse': 27, 'c-klasse': 5, 'e-klasse': 8, 'gla': 34, 'glb': 48, 'glc': 37, 'gle': 38, 'eqa': 50, 'eqb': 51, 'eqc': 47 },
  'volkswagen': { 'golf': 9, 'polo': 18, 'tiguan': 28, 't-roc': 34, 't-cross': 37, 'id3': 42, 'id4': 43, 'id5': 47, 'passat': 17, 'up': 30, 'touran': 26, 'arteon': 33 },
  'audi': { 'a1': 19, 'a3': 2, 'a4': 4, 'a5': 14, 'a6': 5, 'q2': 39, 'q3': 25, 'q5': 22, 'q7': 18, 'q8': 37, 'e-tron': 38, 'e-tron-gt': 41 },
  'toyota': { 'aygo': 16, 'yaris': 15, 'corolla': 4, 'c-hr': 22, 'rav4': 11, 'yaris-cross': 24, 'bz4x': 25 },
  'ford': { 'fiesta': 7, 'focus': 8, 'puma': 22, 'kuga': 13, 'mustang': 15, 'explorer': 5 },
  'renault': { 'clio': 4, 'captur': 26, 'megane': 12, 'kadjar': 27, 'arkana': 31, 'zoe': 29, 'scenic': 19 },
  'peugeot': { '108': 24, '208': 16, '308': 17, '2008': 20, '3008': 18, '5008': 19, '508': 22, 'e-208': 27, 'e-2008': 28 },
  'kia': { 'picanto': 7, 'rio': 9, 'ceed': 15, 'sportage': 11, 'niro': 14, 'ev6': 18, 'stonic': 16, 'xceed': 17 },
  'hyundai': { 'i10': 23, 'i20': 24, 'i30': 22, 'tucson': 16, 'kona': 27, 'ioniq-5': 30, 'bayon': 29 },
  'tesla': { 'model-3': 2, 'model-s': 1, 'model-x': 3, 'model-y': 4 },
  'porsche': { '911': 1, 'cayenne': 4, 'macan': 8, 'panamera': 5, 'taycan': 9, '718': 10 },
  'volvo': { 'xc40': 10, 'xc60': 7, 'xc90': 8, 'v60': 5, 'v90': 9, 'c40': 11, 'ex30': 12, 's60': 3, 's90': 6 },
  'skoda': { 'fabia': 3, 'octavia': 7, 'superb': 11, 'karoq': 14, 'kodiaq': 13, 'kamiq': 15, 'enyaq': 16, 'scala': 17 },
  'seat': { 'ibiza': 4, 'leon': 6, 'arona': 14, 'ateca': 12, 'tarraco': 15 },
  'opel': { 'corsa': 5, 'astra': 2, 'mokka': 23, 'crossland': 27, 'grandland': 26, 'insignia': 13 },
  'nissan': { 'qashqai': 12, 'juke': 10, 'leaf': 11, 'micra': 6, 'ariya': 16, 'x-trail': 14 },
  'mazda': { '2': 25, '3': 1, 'cx-3': 8, 'cx-30': 9, 'cx-5': 7, 'mx-5': 4 },
  'fiat': { '500': 27, 'panda': 11, 'tipo': 24, '500x': 28, '500e': 30 },
  'citroen': { 'c3': 12, 'c4': 13, 'c5-aircross': 22, 'berlingo': 5, 'e-c4': 24 }
}

async function scrapeMobileDe(filter) {
  const label = 'Mobile.de'
  console.log(`  🌐 ${label}: starten...`)

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled']
  })
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    locale: 'nl-NL',
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders: {
      'Accept-Language': 'nl-NL,nl;q=0.9,de;q=0.8',
    }
  })
  const page = await ctx.newPage()
  await voegAdBlockerToe(page)

  const merk = normalize(filter.merk)
  const model = normalize(filter.model)

  // Bouw mobile.de zoek-URL met numerieke IDs
  const merkId = MOBILE_DE_MERKEN[merk]
  if (!merkId) {
    console.warn(`  ⚠️ ${label}: merk '${merk}' niet gevonden in ID-mapping, overslaan`)
    await browser.close()
    return []
  }

  const modelMap = MOBILE_DE_MODELLEN[merk] || {}
  const modelId = modelMap[model] || ''
  const msParam = modelId ? `${merkId};;${modelId}` : `${merkId};;`

  let params = `s=Car&vc=Car&ms=${msParam}`
  if (filter.prijsMin) params += `&pr=${filter.prijsMin}:`
  else params += '&pr=:'
  if (filter.prijsMax) params += filter.prijsMin ? `${filter.prijsMax}` : `${filter.prijsMax}`
  if (filter.jaarMin) params += `&fr=${filter.jaarMin}:`
  if (filter.kmMax) params += `&ml=:${filter.kmMax}`

  // VAT filter — alleen BTW-aftrekbare voertuigen
  params += '&vatable=true'

  // Sorteer op nieuwste
  params += '&sb=doc&od=down'

  const url = `https://www.mobile.de/nl/voertuigen/zoek.html?${params}`
  console.log(`  🔗 ${label}: ${url}`)

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
    console.log(`  📄 ${label}: pagina geladen, wacht op content...`)
    await randomDelay(2500, 5000)

    // Cookie-banner wegklikken
    const cookieSelectors = [
      'button[class*="mde-consent-accept"]',
      '[data-testid="consent-accept"]',
      'button:has-text("Einverstanden")',
      'button:has-text("Akkoord")',
      'button:has-text("Alles accepteren")',
      '#consentAccept',
      '[class*="gdpr"] button',
    ]
    for (const sel of cookieSelectors) {
      try {
        const btn = await page.$(sel)
        if (btn) {
          await btn.click()
          console.log(`  🍪 ${label}: cookie-banner gesloten via ${sel}`)
          await randomDelay(1000, 2000)
          break
        }
      } catch { /* probeer volgende */ }
    }
    await randomDelay(1500, 3000)

    // Wacht op listings
    const listingSelectors = [
      'a[class*="BaseListing_containerLink"]',
      '[data-testid^="listing-"]',
      'article[class*="listing"]',
      '.cBox-body--resultsList a',
    ]

    let gevondenSelector = null
    for (const sel of listingSelectors) {
      try {
        const el = await page.waitForSelector(sel, { timeout: 5000 })
        if (el) {
          gevondenSelector = sel
          console.log(`  ✅ ${label}: listings gevonden via '${sel}'`)
          break
        }
      } catch { /* probeer volgende */ }
    }

    if (!gevondenSelector) {
      const pageTitle = await page.title()
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 500) ?? '')
      console.warn(`  ⚠️ ${label}: GEEN listings gevonden!`)
      console.warn(`  📋 Paginatitel: "${pageTitle}"`)
      console.warn(`  📋 Body: ${bodyText.slice(0, 300)}`)
      try {
        await page.screenshot({ path: '/tmp/mobile-de-debug.png', fullPage: false })
        console.warn(`  📸 ${label}: debug screenshot: /tmp/mobile-de-debug.png`)
      } catch { }
      return []
    }

    // Scroll voor lazy-loading
    for (let i = 0; i < 4; i++) {
      await page.evaluate(() => window.scrollBy(0, 1200))
      await randomDelay(800, 1500)
    }

    const resultaten = await page.evaluate(params => {
      let kaarten = document.querySelectorAll('a[class*="BaseListing_containerLink"]')
      if (!kaarten.length) kaarten = document.querySelectorAll('[data-testid^="listing-"]')

      return Array.from(kaarten).slice(0, 80).map(k => {
        const href = k.getAttribute('href') ?? ''
        const titel = (k.querySelector('h2') ?? k.querySelector('[class*="ListingTitle"]'))?.textContent?.trim()
        const prijsEl = k.querySelector('[class*="PriceSection_mainPrice"] > span') ?? k.querySelector('[class*="PriceLabel"]')
        const prijs = prijsEl?.textContent
        const img = k.querySelector('img')?.src

        // Metadata zit in een section met bullets
        const metaSection = k.querySelector('section')
        const metaText = metaSection?.textContent ?? ''

        // Bouwjaar (zoek naar 4 cijfers na "reg." of gewoon 4 cijfers dat een jaar kan zijn)
        const bouwjaarMatch = metaText.match(/(?:reg\.\s*\d{2}\/)?(\d{4})/) || metaText.match(/(20\d{2})|(19\d{2})/)
        const bouwjaar = bouwjaarMatch ? parseInt(bouwjaarMatch[1] || bouwjaarMatch[0]) : null

        // Kilometerstand
        const kmMatch = metaText.match(/([\d.]+)\s*km/i)
        const km = kmMatch ? parseInt(kmMatch[1].replace(/\./g, '')) : null

        // Brandstof
        let brandstof = null
        const bsLower = metaText.toLowerCase()
        if (bsLower.includes('benzine') || bsLower.includes('benzin')) brandstof = 'benzine'
        else if (bsLower.includes('diesel')) brandstof = 'diesel'
        else if (bsLower.includes('elektr') || bsLower.includes('electric')) brandstof = 'elektrisch'
        else if (bsLower.includes('hybride') || bsLower.includes('hybrid')) brandstof = 'hybride'
        else if (bsLower.includes('lpg')) brandstof = 'lpg'
        else if (bsLower.includes('cng')) brandstof = 'cng'

        // ID uit URL
        const id = href.match(/\/(\d{5,})\/?/)?.[1]
          ?? href.match(/id=(\d+)/)?.[1]
          ?? null

        return {
          platform: 'mobile-de',
          externe_id: id,
          url: href.startsWith('http') ? href : `https://www.mobile.de${href}`,
          titel: titel?.slice(0, 200) ?? null,
          prijs: prijs ? parseInt(prijs.replace(/[^\d]/g, '')) || null : null,
          bouwjaar,
          kilometerstand: km,
          merk: params.merk,
          model: params.model,
          brandstof: brandstof || params.brandstof,
          transmissie: params.transmissie,
          thumbnail_url: img ?? null
        }
      }).filter(a => a.externe_id && a.url && a.url.length > 20)
    }, { merk: filter.merk, model: filter.model, brandstof: filter.brandstof, transmissie: filter.transmissie })

    console.log(`  📦 ${label}: ${resultaten.length} advertenties gevonden`)
    return resultaten

  } catch (e) {
    console.error(`  ❌ ${label} fout:`, e.message)
    try {
      await page.screenshot({ path: '/tmp/mobile-de-error.png', fullPage: false })
    } catch { }
    return []
  } finally {
    await browser.close()
  }
}

// ── Hoofd-run (PARALLEL) ──────────────────────────────────────
let isScraping = false

async function run() {
  if (isScraping) {
    console.log(`[${new Date().toLocaleTimeString('nl-NL')}] ⏳ Scraper is al bezig, overslaan...`)
    return
  }
  isScraping = true

  const tijd = new Date().toLocaleTimeString('nl-NL')

  // Multi-tenant: probeer filters uit DB te laden
  let filters = []
  let userMap = new Map() // ad externe_id → users to notify
  let isMultiTenant = false
  const maxConcurrent = 4

  const dbFilters = await haalFiltersUitDB()
  if (dbFilters && dbFilters.length > 0) {
    isMultiTenant = true
    const grouped = groepeerFilters(dbFilters)
    filters = grouped
    console.log(`\n[${tijd}] ▶ Multi-tenant scraper (${dbFilters.length} filters van ${new Set(dbFilters.map(f => f.user_id)).size} users)`)
  } else {
    console.log(`\n[${tijd}] ⚠ Geen actieve filters gevonden in de database. Gebruikers moeten eerst filters aanmaken in het dashboard.`)
    isScraping = false
    return
  }

  try {
    const taken = []

    for (const filter of filters) {
      const lbl = `${filter.merk} ${filter.model}`

      const hasMP = !isMultiTenant || filter.users.some(u => u.filter.site_marktplaats !== false)
      const hasASNL = !isMultiTenant || filter.users.some(u => u.filter.site_autoscout_nl !== false)
      const hasASDE = !isMultiTenant || filter.users.some(u => u.filter.site_autoscout_de !== false)
      const hasGP = !isMultiTenant || filter.users.some(u => u.filter.site_gaspedaal !== false)
      const hasMOB = !isMultiTenant || filter.users.some(u => u.filter.site_mobile_de !== false)

      if (hasMP) {
        taken.push(async () => {
          const ads = await scrapeMarktplaats(filter)
          return ads.map(a => ({ ...a, _users: filter.users }))
        })
      }
      if (hasASNL) {
        taken.push(async () => {
          const ads = await scrapeAutoscout(filter, 'nl')
          return ads.map(a => ({ ...a, _users: filter.users }))
        })
      }
      if (hasASDE) {
        taken.push(async () => {
          const ads = await scrapeAutoscout(filter, 'de')
          return ads.map(a => ({ ...a, _users: filter.users }))
        })
      }
      if (hasGP) {
        taken.push(async () => {
          const ads = await scrapeGaspedaal(filter)
          return ads.map(a => ({ ...a, _users: filter.users }))
        })
      }
      if (hasMOB) {
        taken.push(async () => {
          const ads = await scrapeMobileDe(filter)
          return ads.map(a => ({ ...a, _users: filter.users }))
        })
      }
    }

    console.log(`  📋 ${taken.length} taken in wachtrij`)
    const resultaten = await runPool(taken, maxConcurrent)
    const alle = resultaten.flat()
    console.log(`  📦 Totaal ${alle.length} advertenties gevonden, opslaan...`)

    const nieuw = await slaOp(alle, isMultiTenant)
    console.log(`  ✅ ${nieuw} nieuw  /  ${alle.length} gevonden`)
  } catch (e) {
    console.error(`  ❌ Algemene scraper-fout:`, e.message)
  } finally {
    isScraping = false
    console.log(`[${new Date().toLocaleTimeString('nl-NL')}] ◀ Klaar`)
  }
}

// Direct uitvoeren + daarna elke 3 minuten
run()
cron.schedule('*/3 * * * *', run)

// ── Gaspedaal.nl ─────────────────────────────────────────────

async function scrapeGaspedaal(filter) {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  })
  const ctx = await browser.newContext({ userAgent: UA, locale: 'nl-NL' })
  const page = await ctx.newPage()
  await voegAdBlockerToe(page)

  const merk = normalize(filter.merk)
  const model = normalize(filter.model)
  
  // Bouw Gaspedaal URL
  const query = []
  if (filter.prijsMin) query.push(`pmin=${filter.prijsMin}`)
  if (filter.prijsMax) query.push(`pmax=${filter.prijsMax}`)
  if (filter.jaarMin) query.push(`bmin=${filter.jaarMin}`)
  if (filter.kmMax) query.push(`kmax=${filter.kmMax}`)
  query.push('srt=df-a') // Sorteren op relevantie/nieuw

  const url = `https://www.gaspedaal.nl/${merk}/${model}?${query.join('&')}`
  console.log(`  🔗 Gaspedaal URL: ${url}`)

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await randomDelay()

    const ads = await page.evaluate(({ merkOrig, modelOrig, gpUrl }) => {
      const items = Array.from(document.querySelectorAll('div[data-testid="occasion-item"]'))
      return items.slice(0, 30).map(item => {
        const domId = item.getAttribute('id') || ''
        const titel = item.querySelector('h2')?.innerText || ''
        const prijsRaw = item.querySelector('.text-white.font-bold, [data-testid="price"]')?.innerText || '0'
        const prijs = parseInt(prijsRaw.replace(/\D/g, '')) || 0
        
        const cardText = item.innerText
        const kmMatch = cardText.match(/Km\.stand:[\s]*([\d.]+)/i)
        const jaarMatch = cardText.match(/Bouwjaar:[\s]*(\d{4})/i)
        
        const km = kmMatch ? parseInt(kmMatch[1].replace(/\./g, '')) : 0
        const jaar = jaarMatch ? parseInt(jaarMatch[1]) : 0
        const thumb = item.querySelector('img')?.src || ''

        // Pak de redirect-link (gaspedaal.nl/api/proxy/redirect/vehicle/ID)
        const linkEl = item.querySelector('a[href*="/redirect/"]') 
                    || item.querySelector('a[href]') 
                    || item.closest('a')
        const link = linkEl?.href || ''
        
        // Haal het vehicle-ID uit de redirect URL (uniekere identifier)
        const vehicleIdMatch = link.match(/vehicle\/(\d+)/)
        const externeId = vehicleIdMatch ? vehicleIdMatch[1] : domId.replace(/\D/g, '')

        // Brandstof & transmissie staan direct in de kaarttekst
        let brandstof = null
        if (cardText.includes('Benzine')) brandstof = 'Benzine'
        else if (cardText.includes('Diesel')) brandstof = 'Diesel'
        else if (cardText.includes('Hybride')) brandstof = 'Hybride'
        else if (cardText.includes('Elektrisch')) brandstof = 'Elektrisch'
        else if (cardText.includes('LPG')) brandstof = 'LPG'

        let transmissie = null
        if (cardText.includes('Automaat')) transmissie = 'Automaat'
        else if (cardText.includes('Handgeschakeld')) transmissie = 'Handgeschakeld'

        return {
          externe_id: externeId,
          platform: 'gaspedaal',
          titel: titel || `${merkOrig} ${modelOrig}`,
          prijs,
          kilometerstand: km,
          bouwjaar: jaar,
          brandstof,
          transmissie,
          url: link || `${gpUrl}#${domId}`,
          thumbnail_url: thumb,
          merk: merkOrig,
          model: modelOrig
        }
      }).filter(a => a.externe_id && a.prijs > 0)
    }, { merkOrig: filter.merk, modelOrig: filter.model, gpUrl: url })

    return ads
  } catch (e) {
    console.error(`  ❌ Gaspedaal fout:`, e.message)
    return []
  } finally {
    await browser.close()
  }
}

async function haalExtraStatsGaspedaal(browser, url) {
  const ctx = await browser.newContext({ userAgent: UA })
  const page = await ctx.newPage()
  await voegAdBlockerToe(page)
  
  const statsMap = { brandstof: '', transmissie: '', kenteken: '', sinds: '', bekeken: '', bewaard: '' }

  try {
    // Om stats te krijgen op Gaspedaal moeten we op de kaart klikken
    // Maar we hebben alleen de ID. We gaan naar de zoekpagina en klikken op de ID.
    const id = url.split('/').pop()
    const searchUrl = `https://www.gaspedaal.nl/zoeken?id=${id}`
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
    
    // Klik op het item om side-panel te openen
    await page.click(`#${id}`, { timeout: 5000 }).catch(() => {})
    await wacht(1500)

    // Wacht op side-panel
    await page.waitForSelector('.border-pumpkin, a[href*="/api/proxy/redirect/"]', { timeout: 8000 }).catch(() => {})

    const extra = await page.evaluate(() => {
      const result = { bekeken: '0x', bewaard: '0x' }
      const text = document.body.innerText.toLowerCase()
      
      // Brandstof herkenning
      if (text.includes('benzine')) result.brandstof = 'Benzine'
      else if (text.includes('diesel')) result.brandstof = 'Diesel'
      else if (text.includes('hybride')) result.brandstof = 'Hybride'
      else if (text.includes('elektrisch')) result.brandstof = 'Elektrisch'

      // Transmissie
      if (text.includes('automaat')) result.transmissie = 'Automaat'
      else if (text.includes('handgeschakeld')) result.transmissie = 'Handgeschakeld'

      // Bron URL (De echte link naar Marktplaats/AutoScout/etc)
      // We zoeken eerst naar de primaire (oranje) knop, dan naar andere redirect links
      const link = document.querySelector('a.border-pumpkin[href*="/api/proxy/redirect/"]') || 
                   document.querySelector('a[href*="/api/proxy/redirect/"]')
      if (link) result.url = link.href

      return result
    })

    Object.assign(statsMap, extra)
  } catch (e) {
    console.warn(`  ⚠️ Gaspedaal deep scrape waarschuwing:`, e.message)
  } finally {
    await page.close()
  }
  return statsMap
}
