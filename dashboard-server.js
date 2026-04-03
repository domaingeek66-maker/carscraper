import express from 'express'
import { createClient } from '@supabase/supabase-js'
import { existsSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { exec } from 'child_process'
import { promisify } from 'util'
import dotenv from 'dotenv'
import dns from 'dns'

// Forceer IPv4 (Node v22 fix)
if (dns.setDefaultResultOrder) dns.setDefaultResultOrder('ipv4first')

const execAsync = promisify(exec)
const __dirname = dirname(fileURLToPath(import.meta.url))

// .env laden
let ENV_PATH = join(__dirname, '.env')
if (!existsSync(ENV_PATH) && existsSync('/opt/car-scraper/.env')) ENV_PATH = '/opt/car-scraper/.env'
if (!existsSync(ENV_PATH) && existsSync('/opt/car-scraper-dashboard/.env')) ENV_PATH = '/opt/car-scraper-dashboard/.env'
dotenv.config({ path: ENV_PATH })

const app = express()

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY) {
  console.error('❌ SUPABASE_URL of SUPABASE_KEY ontbreekt in .env!')
}

// Service-role client (voor scraper-operaties, bypass RLS)
const supabase = createClient(process.env.SUPABASE_URL || '', process.env.SUPABASE_KEY || '', {
  auth: { persistSession: false },
  global: {
    fetch: (...args) => fetch(...args).catch(err => {
      if (err.message.includes('fetch failed')) return fetch(...args)
      throw err
    })
  }
})

app.use(express.json())
app.use(express.static(join(__dirname, 'public')))

// ══════════════════════════════════════════════════════════════
//  AUTH MIDDLEWARE
// ══════════════════════════════════════════════════════════════

function getUserClient(token) {
  return createClient(process.env.SUPABASE_URL || '', process.env.SUPABASE_KEY || '', {
    auth: { persistSession: false },
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: (...args) => fetch(...args).catch(err => {
        if (err.message.includes('fetch failed')) return fetch(...args)
        throw err
      })
    }
  })
}

async function auth(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '')
  if (!token) return res.status(401).json({ error: 'Niet ingelogd' })

  const { data: { user }, error } = await supabase.auth.getUser(token)
  if (error || !user) return res.status(401).json({ error: 'Ongeldige sessie' })

  req.user = user
  req.token = token
  req.userClient = getUserClient(token)
  next()
}

// Optionele auth — als er een token is, gebruik die
async function optionalAuth(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '')
  if (token) {
    const { data: { user } } = await supabase.auth.getUser(token)
    if (user) {
      req.user = user
      req.token = token
      req.userClient = getUserClient(token)
    }
  }
  next()
}

// Admin check
async function adminOnly(req, res, next) {
  const { data } = await supabase.from('profielen').select('rol').eq('id', req.user.id).single()
  if (data?.rol !== 'admin') return res.status(403).json({ error: 'Geen admin rechten' })
  next()
}

// ══════════════════════════════════════════════════════════════
//  AUTH ENDPOINTS
// ══════════════════════════════════════════════════════════════

app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, naam, invite_code } = req.body
    if (!email || !password) return res.status(400).json({ error: 'Email en wachtwoord verplicht' })
    if (!invite_code) return res.status(400).json({ error: 'Uitnodigingscode verplicht' })

    // Valideer invite code
    const { data: code, error: codeErr } = await supabase
      .from('invite_codes')
      .select('*')
      .eq('code', invite_code.trim().toUpperCase())
      .is('gebruikt_door', null)
      .single()

    if (codeErr || !code) {
      return res.status(400).json({ error: 'Ongeldige of al gebruikte uitnodigingscode' })
    }

    // Check verloopdatum
    if (code.verloopt_op && new Date(code.verloopt_op) < new Date()) {
      return res.status(400).json({ error: 'Uitnodigingscode is verlopen' })
    }

    const { data, error } = await supabase.auth.signUp({ email, password })
    if (error) return res.status(400).json({ error: error.message })

    // Naam updaten in profiel
    if (naam && data.user) {
      await supabase.from('profielen').update({ naam }).eq('id', data.user.id)
    }

    // Markeer code als gebruikt
    await supabase.from('invite_codes').update({
      gebruikt_door: data.user.id,
      gebruikt_op: new Date().toISOString()
    }).eq('id', code.id)

    res.json({ ok: true, user: data.user })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body
    if (!email || !password) return res.status(400).json({ error: 'Email en wachtwoord verplicht' })

    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) return res.status(401).json({ error: error.message })

    res.json({
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      user: {
        id: data.user.id,
        email: data.user.email
      }
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/auth/refresh', async (req, res) => {
  try {
    const { refresh_token } = req.body
    const { data, error } = await supabase.auth.refreshSession({ refresh_token })
    if (error) return res.status(401).json({ error: error.message })

    res.json({
      token: data.session.access_token,
      refresh_token: data.session.refresh_token
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/auth/logout', auth, async (req, res) => {
  await supabase.auth.signOut()
  res.json({ ok: true })
})

// ══════════════════════════════════════════════════════════════
//  PROFIEL ENDPOINTS
// ══════════════════════════════════════════════════════════════

app.get('/api/profiel', auth, async (req, res) => {
  try {
    const { data, error } = await req.userClient
      .from('profielen')
      .select('*')
      .eq('id', req.user.id)
      .single()

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.patch('/api/profiel', auth, async (req, res) => {
  try {
    const allowed = ['naam', 'telegram_token', 'telegram_chat_id']
    const updates = {}
    for (const key of allowed) {
      if (req.body[key] !== undefined) updates[key] = req.body[key]
    }

    const { data, error } = await req.userClient
      .from('profielen')
      .update(updates)
      .eq('id', req.user.id)
      .select()
      .single()

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Test Telegram notificatie
app.post('/api/profiel/test-telegram', auth, async (req, res) => {
  try {
    const { data: profiel } = await req.userClient
      .from('profielen')
      .select('telegram_token, telegram_chat_id, naam, email')
      .eq('id', req.user.id)
      .single()

    if (!profiel?.telegram_token || !profiel?.telegram_chat_id) {
      return res.status(400).json({ error: 'Vul eerst je Telegram token en chat ID in' })
    }

    const { default: TelegramBot } = await import('node-telegram-bot-api')
    const bot = new TelegramBot(profiel.telegram_token, { polling: false })
    await bot.sendMessage(profiel.telegram_chat_id,
      `🚗 *Car Scraper Test*\n\nHoi ${profiel.naam || profiel.email}! Je Telegram notificaties werken. 🎉\n\nJe ontvangt hier straks meldingen als er nieuwe auto's worden gevonden.`,
      { parse_mode: 'Markdown' }
    )

    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: `Telegram fout: ${err.message}` })
  }
})

// ══════════════════════════════════════════════════════════════
//  FILTER ENDPOINTS (per user)
// ══════════════════════════════════════════════════════════════

app.get('/api/filters', auth, async (req, res) => {
  try {
    const { data, error } = await req.userClient
      .from('filters')
      .select('*')
      .eq('user_id', req.user.id)
      .order('aangemaakt_op', { ascending: false })

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/filters', auth, async (req, res) => {
  try {
    // Check limiet
    const { count } = await req.userClient
      .from('filters')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', req.user.id)

    const { data: profiel } = await req.userClient
      .from('profielen')
      .select('max_filters')
      .eq('id', req.user.id)
      .single()

    if (count >= (profiel?.max_filters || 3)) {
      return res.status(400).json({ error: `Maximum ${profiel?.max_filters || 3} filters bereikt` })
    }

    const filter = {
      user_id: req.user.id,
      naam: req.body.naam || 'Nieuwe zoekopdracht',
      merk: req.body.merk || null,
      model: req.body.model || null,
      brandstof: req.body.brandstof || null,
      transmissie: req.body.transmissie || null,
      prijs_min: req.body.prijs_min || null,
      prijs_max: req.body.prijs_max || null,
      jaar_min: req.body.jaar_min || null,
      km_max: req.body.km_max || null,
      actief: true,
      site_marktplaats: req.body.site_marktplaats !== false,
      site_autoscout_nl: req.body.site_autoscout_nl !== false,
      site_autoscout_de: req.body.site_autoscout_de !== false,
      site_gaspedaal: req.body.site_gaspedaal !== false,
      site_mobile_de: req.body.site_mobile_de !== false
    }

    const { data, error } = await req.userClient
      .from('filters')
      .insert(filter)
      .select()
      .single()

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.patch('/api/filters/:id', auth, async (req, res) => {
  try {
    const allowed = ['naam', 'merk', 'model', 'brandstof', 'transmissie',
                      'prijs_min', 'prijs_max', 'jaar_min', 'km_max', 'actief',
                      'site_marktplaats', 'site_autoscout_nl', 'site_autoscout_de',
                      'site_gaspedaal', 'site_mobile_de']
    const updates = {}
    for (const key of allowed) {
      if (req.body[key] !== undefined) updates[key] = req.body[key]
    }

    const { data, error } = await req.userClient
      .from('filters')
      .update(updates)
      .eq('id', req.params.id)
      .eq('user_id', req.user.id)
      .select()
      .single()

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/filters/:id', auth, async (req, res) => {
  try {
    const { error } = await req.userClient
      .from('filters')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user.id)

    if (error) return res.status(500).json({ error: error.message })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ══════════════════════════════════════════════════════════════
//  ADVERTENTIES (per user - Optie B)
// ══════════════════════════════════════════════════════════════

app.get('/api/aanbod', auth, async (req, res) => {
  try {
    const {
      merk, model, platform, gezien, favoriet, brandstof,
      prijsMin, prijsMax, sorteer = 'aangemaakt_op',
      richting = 'desc', pagina = 1, perPagina = 50
    } = req.query

    // Alleen eigen ads
    let q = req.userClient.from('advertenties').select('*', { count: 'exact' })
      .eq('user_id', req.user.id)

    if (merk) q = q.ilike('merk', `%${merk}%`)
    if (model) q = q.ilike('model', `%${model}%`)
    if (platform) q = q.eq('platform', platform)
    if (brandstof) q = q.ilike('brandstof', `%${brandstof}%`)
    if (gezien !== undefined && gezien !== '') q = q.eq('gezien', gezien === 'true')
    if (favoriet !== undefined && favoriet !== '') q = q.eq('favoriet', favoriet === 'true')
    if (prijsMin) q = q.gte('prijs', parseInt(prijsMin))
    if (prijsMax) q = q.lte('prijs', parseInt(prijsMax))

    const p = Math.max(1, parseInt(pagina) || 1)
    const pp = Math.max(1, Math.min(100, parseInt(perPagina) || 50))
    const van = (p - 1) * pp

    q = q.order(sorteer, { ascending: richting === 'asc' })
      .range(van, van + pp - 1)

    const { data, error, count } = await q
    if (error) return res.status(500).json({ error: error.message })
    res.json({ data, count, pagina: p, perPagina: pp })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Advertentie updaten (gezien/favoriet/notities)
app.patch('/api/aanbod/:id', auth, async (req, res) => {
  try {
    const allowed = ['gezien', 'favoriet', 'notities']
    const updates = {}
    for (const key of allowed) {
      if (req.body[key] !== undefined) updates[key] = req.body[key]
    }

    const { data, error } = await req.userClient
      .from('advertenties')
      .update(updates)
      .eq('id', req.params.id)
      .eq('user_id', req.user.id)
      .select()
      .single()

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/aanbod/:id', auth, async (req, res) => {
  try {
    const { error } = await req.userClient.from('advertenties').delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user.id)
    if (error) return res.status(500).json({ error: error.message })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ══════════════════════════════════════════════════════════════
//  STATISTIEKEN (per user)
// ══════════════════════════════════════════════════════════════

app.get('/api/stats', auth, async (req, res) => {
  try {
    const uid = req.user.id
    const uc = req.userClient
    const [totaal, ongelezen, favorieten, mp, asnl, asde, gp, mob] = await Promise.all([
      uc.from('advertenties').select('*', { count: 'exact', head: true }).eq('user_id', uid),
      uc.from('advertenties').select('*', { count: 'exact', head: true }).eq('user_id', uid).eq('gezien', false),
      uc.from('advertenties').select('*', { count: 'exact', head: true }).eq('user_id', uid).eq('favoriet', true),
      uc.from('advertenties').select('*', { count: 'exact', head: true }).eq('user_id', uid).eq('platform', 'marktplaats'),
      uc.from('advertenties').select('*', { count: 'exact', head: true }).eq('user_id', uid).eq('platform', 'autoscout24-nl'),
      uc.from('advertenties').select('*', { count: 'exact', head: true }).eq('user_id', uid).eq('platform', 'autoscout24-de'),
      uc.from('advertenties').select('*', { count: 'exact', head: true }).eq('user_id', uid).eq('platform', 'gaspedaal'),
      uc.from('advertenties').select('*', { count: 'exact', head: true }).eq('user_id', uid).eq('platform', 'mobile-de')
    ])

    res.json({
      totaal: totaal.count ?? 0,
      ongelezen: ongelezen.count ?? 0,
      favorieten: favorieten.count ?? 0,
      platforms: {
        marktplaats: mp.count ?? 0,
        autoscout_nl: asnl.count ?? 0,
        autoscout_de: asde.count ?? 0,
        gaspedaal: gp.count ?? 0,
        'mobile-de': mob.count ?? 0
      }
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ══════════════════════════════════════════════════════════════
//  ADMIN ENDPOINTS
// ══════════════════════════════════════════════════════════════

app.get('/api/admin/users', auth, adminOnly, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('profielen')
      .select('id, email, naam, rol, max_filters, aangemaakt_op')
      .order('aangemaakt_op', { ascending: false })

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.patch('/api/admin/users/:id', auth, adminOnly, async (req, res) => {
  try {
    const allowed = ['rol', 'max_filters']
    const updates = {}
    for (const key of allowed) {
      if (req.body[key] !== undefined) updates[key] = req.body[key]
    }

    const { data, error } = await supabase
      .from('profielen')
      .update(updates)
      .eq('id', req.params.id)
      .select()
      .single()

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── Invite Codes ──────────────────────────────────────────────

app.get('/api/admin/invite-codes', auth, adminOnly, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('invite_codes')
      .select('*, profielen!invite_codes_gebruikt_door_fkey(email)')
      .order('aangemaakt_op', { ascending: false })

    if (error) {
      // Fallback zonder join als FK niet bestaat
      const { data: d2, error: e2 } = await supabase
        .from('invite_codes')
        .select('*')
        .order('aangemaakt_op', { ascending: false })
      if (e2) return res.status(500).json({ error: e2.message })
      return res.json(d2)
    }
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/admin/invite-codes', auth, adminOnly, async (req, res) => {
  try {
    const { aantal = 1, verloopt_dagen } = req.body
    const codes = []

    for (let i = 0; i < Math.min(aantal, 20); i++) {
      const code = generateCode()
      const row = {
        code,
        aangemaakt_door: req.user.id,
        verloopt_op: verloopt_dagen ? new Date(Date.now() + verloopt_dagen * 86400000).toISOString() : null
      }
      codes.push(row)
    }

    const { data, error } = await supabase
      .from('invite_codes')
      .insert(codes)
      .select()

    if (error) return res.status(500).json({ error: error.message })
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/admin/invite-codes/:id', auth, adminOnly, async (req, res) => {
  try {
    const { error } = await supabase
      .from('invite_codes')
      .delete()
      .eq('id', req.params.id)
      .is('gebruikt_door', null) // Alleen ongebruikte codes verwijderen

    if (error) return res.status(500).json({ error: error.message })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // Geen verwarrende tekens (0/O, 1/I/L)
  let code = ''
  for (let i = 0; i < 8; i++) code += chars[Math.floor(Math.random() * chars.length)]
  return code.slice(0, 4) + '-' + code.slice(4)
}

// ══════════════════════════════════════════════════════════════
//  UTILITY ENDPOINTS (ongewijzigd)
// ══════════════════════════════════════════════════════════════

app.get('/api/test-db', async (req, res) => {
  try {
    const start = Date.now()
    const { data, error } = await supabase.from('advertenties').select('id').limit(1)
    const duur = Date.now() - start
    if (error) return res.status(500).json({ status: 'fout', message: error.message })
    res.json({ status: 'ok', ms: duur, multi_tenant: true })
  } catch (err) {
    res.status(500).json({ status: 'crash', error: err.message })
  }
})

app.get('/api/marktplaats-ids', async (req, res) => {
  try {
    const { data, error } = await supabase.from('marktplaats_ids').select('data').eq('id', 1).single()
    if (error || !data?.data) return res.json({ merken: {}, brandstof: {}, transmissie: {} })
    res.json(data.data)
  } catch { res.json({ merken: {}, brandstof: {}, transmissie: {} }) }
})

let discoveryBezig = false, discoveryLog = ''

app.post('/api/marktplaats-ids/discover', auth, async (req, res) => {
  if (discoveryBezig) return res.json({ ok: false, error: 'Discovery is al bezig...' })
  discoveryBezig = true; discoveryLog = ''
  res.json({ ok: true, message: 'Discovery gestart...' })

  try {
    let scriptPath = join(__dirname, 'discover-marktplaats-ids.js')
    let runCwd = __dirname
    if (existsSync('/opt/car-scraper/discover-marktplaats-ids.js')) {
      scriptPath = '/opt/car-scraper/discover-marktplaats-ids.js'; runCwd = '/opt/car-scraper'
    }
    const child = exec(`node "${scriptPath}"`, { cwd: runCwd, timeout: 600000 })
    child.stdout?.on('data', d => { discoveryLog += d })
    child.stderr?.on('data', d => { discoveryLog += d })
    child.on('close', () => { discoveryBezig = false })
    child.on('error', () => { discoveryBezig = false })
  } catch (e) { discoveryBezig = false; discoveryLog += '\nFout: ' + e.message }
})

app.get('/api/marktplaats-ids/discover-status', (req, res) => {
  res.json({ bezig: discoveryBezig, log: discoveryLog })
})

// Scraper control (admin only)
app.get('/api/scraper/status', async (req, res) => {
  try {
    const { stdout } = await execAsync('pm2 jlist 2>/dev/null')
    const list = JSON.parse(stdout || '[]')
    const scraper = list.find(p => p.name === 'car-scraper')
    if (!scraper) return res.json({ status: 'gestopt' })
    res.json({
      status: scraper.pm2_env.status,
      uptime: scraper.pm2_env.pm_uptime,
      restarts: scraper.pm2_env.restart_time,
      geheugen: scraper.monit?.memory ?? 0,
      cpu: scraper.monit?.cpu ?? 0
    })
  } catch { res.json({ status: 'onbekend' }) }
})

app.post('/api/scraper/start', auth, adminOnly, async (req, res) => {
  try {
    const { stdout } = await execAsync('pm2 jlist 2>/dev/null')
    const list = JSON.parse(stdout || '[]')
    if (list.find(p => p.name === 'car-scraper')) {
      await execAsync('pm2 restart car-scraper')
    } else {
      await execAsync('pm2 start /opt/car-scraper/scraper.js --name car-scraper')
    }
    await execAsync('pm2 save')
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/scraper/stop', auth, adminOnly, async (req, res) => {
  try { await execAsync('pm2 stop car-scraper'); res.json({ ok: true }) }
  catch (e) { res.status(500).json({ error: e.message }) }
})

app.get('/api/scraper/logs', auth, adminOnly, async (req, res) => {
  try {
    const { stdout } = await execAsync('pm2 logs car-scraper --lines 100 --nostream --raw 2>/dev/null || echo ""')
    res.json({ logs: stdout })
  } catch { res.json({ logs: '' }) }
})

app.post('/api/scraper/run-now', auth, adminOnly, async (req, res) => {
  try { await execAsync('pm2 restart car-scraper'); res.json({ ok: true }) }
  catch (e) { res.status(500).json({ error: e.message }) }
})

// ══════════════════════════════════════════════════════════════
const PORT = process.env.DASHBOARD_PORT || 3000
app.listen(PORT, () => console.log(`🚗 Car Scraper Dashboard (multi-tenant) draait op http://localhost:${PORT}`))
