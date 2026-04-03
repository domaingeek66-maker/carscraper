import { createClient } from '@supabase/supabase-js'
import 'dotenv/config'

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY)

async function checkSchema() {
  const { data, error } = await supabase
    .from('advertenties')
    .select('*')
    .limit(1)

  if (error) {
    console.error('❌ Error:', error.message)
    return
  }

  if (data && data.length > 0) {
    console.log('--- COLUMNS ---')
    Object.keys(data[0]).forEach(k => console.log(k))
    console.log('---------------')
  } else {
    console.log('Table is empty. Cannot determine columns via select *')
  }
}

checkSchema()
