import { createClient } from '@supabase/supabase-js'
import 'dotenv/config'

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY)

async function checkIds() {
  const { data, error } = await supabase
    .from('marktplaats_ids')
    .select('data')
    .eq('id', 1)
    .single()

  if (error) {
    console.error('❌ Error:', error.message)
    return
  }

  if (data && data.data) {
    console.log('--- MARKTPLAATS IDS KEYS ---')
    console.log('Merken:', Object.keys(data.data.merken || {}).slice(0, 10), `(Totaal: ${Object.keys(data.data.merken || {}).length})`)
    console.log('Brandstof:', Object.keys(data.data.brandstof || {}))
    console.log('Transmissie:', Object.keys(data.data.transmissie || {}))
    console.log('Sample Peugeot:', data.data.merken?.['peugeot'])
    console.log('----------------------------')
  } else {
    console.log('Table is empty or missing data.')
  }
}

checkIds()
