/**
 * Marktplaats Model & Filter ID Discovery Script
 * 
 * Bezoekt elke merk-pagina op Marktplaats en haalt alle model-IDs
 * en brandstof-IDs op uit de sidebar-filters.
 * 
 * Draai: node discover-marktplaats-ids.js
 * Output: marktplaats-ids.json
 */

import { chromium } from 'playwright-extra'
import StealthPlugin from 'puppeteer-extra-plugin-stealth'
import { createClient } from '@supabase/supabase-js'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import dotenv from 'dotenv'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: join(__dirname, '.env') })

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY)

chromium.use(StealthPlugin())

// ── Alle merken die we willen ontdekken ────────────────────────
// Marktplaats slug → label
const MERKEN = {
  'abarth': 'Abarth',
  'alfa-romeo': 'Alfa Romeo',
  'audi': 'Audi',
  'bmw': 'BMW',
  'byd': 'BYD',
  'chevrolet': 'Chevrolet',
  'chrysler': 'Chrysler',
  'citroen': 'Citroën',
  'cupra': 'Cupra',
  'dacia': 'Dacia',
  'dodge': 'Dodge',
  'ds': 'DS',
  'ferrari': 'Ferrari',
  'fiat': 'Fiat',
  'ford': 'Ford',
  'genesis': 'Genesis',
  'honda': 'Honda',
  'hyundai': 'Hyundai',
  'jaguar': 'Jaguar',
  'jeep': 'Jeep',
  'kia': 'Kia',
  'lamborghini': 'Lamborghini',
  'land-rover': 'Land Rover',
  'lexus': 'Lexus',
  'maserati': 'Maserati',
  'mazda': 'Mazda',
  'mercedes-benz': 'Mercedes-Benz',
  'mg': 'MG',
  'mini': 'MINI',
  'mitsubishi': 'Mitsubishi',
  'nissan': 'Nissan',
  'opel': 'Opel',
  'peugeot': 'Peugeot',
  'polestar': 'Polestar',
  'porsche': 'Porsche',
  'renault': 'Renault',
  'saab': 'Saab',
  'seat': 'SEAT',
  'skoda': 'Škoda',
  'smart': 'Smart',
  'subaru': 'Subaru',
  'suzuki': 'Suzuki',
  'tesla': 'Tesla',
  'toyota': 'Toyota',
  'volkswagen': 'Volkswagen',
  'volvo': 'Volvo',
}

function wacht(ms) {
  return new Promise(r => setTimeout(r, ms))
}

function randomDelay(min = 1500, max = 3500) {
  return wacht(min + Math.random() * (max - min))
}

// ── Extract filter IDs from a brand page ─────────────────────
async function extractMarktplaatsData(page, merkSlug) {
  const url = `https://www.marktplaats.nl/l/auto-s/${merkSlug}/`
  console.log(`  🔗 Navigeren naar ${url}`)

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await randomDelay(2000, 3000)

    // Cookie-banner wegklikken (alleen eerste keer nodig)
    const cookieBtns = await page.$$('button:has-text("Accepteren"), button:has-text("Akkoord"), #didomi-notice-agree-button')
    if (cookieBtns.length > 0) {
      await cookieBtns[0].click().catch(() => { })
      await randomDelay(1000, 1500)
    }

    // Haal de interne data op uit window.__NEXT_DATA__
    const nextData = await page.evaluate(() => {
      try {
        const props = window.__NEXT_DATA__.props.pageProps
        return props.searchRequestAndResponse?.facets || props.facets || []
      } catch (e) {
        return null
      }
    })

    if (!nextData || !Array.isArray(nextData)) {
      console.warn('  ⚠️ Kon window.__NEXT_DATA__ facets niet vinden of het is geen array.')
      return null
    }

    const result = { modellen: {}, brandstof: {}, transmissie: {} }

    // Zoek de juiste facetten
    for (const facet of nextData) {
      const items = facet.attributeGroup?.attributeValues || (Array.isArray(facet.attributeGroup) ? facet.attributeGroup : [])
      
      // Modellen
      if (facet.key === 'model' || facet.key === 'models') {
        for (const item of items) {
          const slug = (item.attributeValueKey || item.attributeValueLabel || '').toLowerCase()
          const id = parseInt(item.attributeValueId)
          if (slug && id) {
            result.modellen[slug] = id
          }
        }
      }

      // Brandstof
      if (facet.key === 'fuel' || facet.key === 'fuelType' || facet.key === 'fuel_type') {
        for (const item of items) {
          const slug = (item.attributeValueKey || item.attributeValueLabel || '').toLowerCase()
          const id = parseInt(item.attributeValueId)
          if (slug && id) {
            result.brandstof[slug] = id
          }
        }
      }

      // Transmissie
      if (facet.key === 'transmission' || facet.key === 'transmissionType') {
        for (const item of items) {
          const slug = (item.attributeValueKey || item.attributeValueLabel || '').toLowerCase()
          const id = parseInt(item.attributeValueId)
          if (slug && id) {
            result.transmissie[slug] = id
          }
        }
      }
    }

    return result
  } catch (e) {
    console.error(`  ❌ Fout bij ophalen data: ${e.message}`)
    return null
  }
}

// ── Hoofd-functie ────────────────────────────────────────────
async function main() {
  console.log('🚀 Marktplaats ID Discovery gestart')
  console.log(`📋 ${Object.keys(MERKEN).length} merken te verwerken\n`)

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  })

  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    locale: 'nl-NL',
    viewport: { width: 1440, height: 900 }
  })

  const page = await ctx.newPage()

  const output = {
    _gegenereerd: new Date().toISOString(),
    _beschrijving: 'Marktplaats model, brandstof en transmissie filter IDs. Gegenereerd door discover-marktplaats-ids.js',
    brandstof: {},
    transmissie: {},
    merken: {}
  }

  let merkNr = 0
  const totaal = Object.keys(MERKEN).length

  for (const [slug, label] of Object.entries(MERKEN)) {
    merkNr++
    console.log(`\n[${merkNr}/${totaal}] 🚗 ${label} (${slug})`)

    try {
      const data = await extractMarktplaatsData(page, slug)

      if (!data || Object.keys(data.modellen).length === 0) {
        console.log(`  ⚠️ Geen modellen gevonden voor ${label}, overslaan...`)
        continue
      }

      // Sla modellen op
      output.merken[slug] = data.modellen

      const aantalModellen = Object.keys(data.modellen).length
      console.log(`  ✅ ${aantalModellen} modellen gevonden`)

      // Merge brandstof & transmissie IDs (deze zijn meestal merk-onafhankelijk bij MP, maar we mergen ze elke keer voor de zekerheid)
      if (Object.keys(data.brandstof).length > 0) {
        output.brandstof = { ...output.brandstof, ...data.brandstof }
      }
      if (Object.keys(data.transmissie).length > 0) {
        output.transmissie = { ...output.transmissie, ...data.transmissie }
      }

    } catch (e) {
      console.error(`  ❌ Fout bij ${label}:`, e.message)
      output.merken[slug] = {}
    }

    // Wacht om niet geblokkeerd te worden
    await randomDelay(1000, 2500)
  }

  await browser.close()

  // Sla op in Supabase
  console.log('\n💾 Opslaan in Supabase...')
  const { error } = await supabase
    .from('marktplaats_ids')
    .upsert({ id: 1, data: output })

  if (error) {
    console.error(`  ❌ Fout bij opslaan in de database:`, error.message)
  } else {
    console.log(`  ✅ Succesvol opgeslagen in Supabase (tabel: marktplaats_ids)`)
  }

  // Statistieken
  const totaalModellen = Object.values(output.merken).reduce((sum, m) => sum + Object.keys(m).length, 0)
  const merkenMet = Object.values(output.merken).filter(m => Object.keys(m).length > 0).length

  console.log('\n' + '═'.repeat(50))
  console.log('📊 RESULTAAT')
  console.log('═'.repeat(50))
  console.log(`  Merken verwerkt: ${totaal}`)
  console.log(`  Merken met modellen: ${merkenMet}`)
  console.log(`  Totaal modellen: ${totaalModellen}`)
  console.log(`  Brandstof types: ${Object.keys(output.brandstof).length}`)
  console.log(`  Transmissie types: ${Object.keys(output.transmissie).length}`)
  console.log('═'.repeat(50))
}

main().catch(e => {
  console.error('Fatale fout:', e)
  process.exit(1)
})
