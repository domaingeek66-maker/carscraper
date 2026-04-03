-- ╔══════════════════════════════════════════════════════════════╗
-- ║  Car Scraper SaaS — Multi-Tenant Database Schema v2.0      ║
-- ║  Optie B: Elke gebruiker heeft EIGEN advertenties          ║
-- ║                                                            ║
-- ║  BELANGRIJK: Activeer eerst Supabase Auth:                 ║
-- ║  Authentication → Providers → Email → Enable               ║
-- ╚══════════════════════════════════════════════════════════════╝

-- ═══════════════════════════════════════════
-- STAP 1: Gebruikersprofielen
-- ═══════════════════════════════════════════
CREATE TABLE IF NOT EXISTS profielen (
  id               UUID REFERENCES auth.users(id) ON DELETE CASCADE PRIMARY KEY,
  email            TEXT,
  naam             TEXT,
  telegram_token   TEXT,
  telegram_chat_id TEXT,
  max_filters      INTEGER DEFAULT 3,
  rol              TEXT DEFAULT 'user',
  aangemaakt_op    TIMESTAMPTZ DEFAULT NOW()
);

-- Auto-profiel aanmaken bij registratie
CREATE OR REPLACE FUNCTION maak_profiel_bij_registratie()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profielen (id, email)
  VALUES (NEW.id, NEW.email);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS bij_registratie ON auth.users;
CREATE TRIGGER bij_registratie
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION maak_profiel_bij_registratie();

-- ═══════════════════════════════════════════
-- STAP 2: Advertenties (per gebruiker!)
-- ═══════════════════════════════════════════
CREATE TABLE IF NOT EXISTS advertenties (
  id             UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id        UUID        REFERENCES profielen(id) ON DELETE CASCADE NOT NULL,
  platform       TEXT        NOT NULL,
  externe_id     TEXT        NOT NULL,
  url            TEXT        NOT NULL,
  titel          TEXT,
  prijs          INTEGER,
  bouwjaar       INTEGER,
  merk           TEXT,
  model          TEXT,
  kilometerstand INTEGER,
  brandstof      TEXT,
  transmissie    TEXT,
  kenteken       TEXT,
  bekeken        TEXT,
  bewaard        TEXT,
  sinds          TEXT,
  thumbnail_url  TEXT,
  gezien         BOOLEAN     DEFAULT FALSE,
  favoriet       BOOLEAN     DEFAULT FALSE,
  notities       TEXT,
  aangemaakt_op  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, platform, externe_id)
);

CREATE INDEX IF NOT EXISTS idx_ads_user     ON advertenties(user_id);
CREATE INDEX IF NOT EXISTS idx_ads_nieuw    ON advertenties(user_id, aangemaakt_op DESC);
CREATE INDEX IF NOT EXISTS idx_ads_prijs    ON advertenties(prijs);
CREATE INDEX IF NOT EXISTS idx_ads_platform ON advertenties(platform);
CREATE INDEX IF NOT EXISTS idx_ads_merk     ON advertenties(merk);
CREATE INDEX IF NOT EXISTS idx_ads_brandstof ON advertenties(brandstof);

-- ═══════════════════════════════════════════
-- STAP 3: Zoekfilters (per gebruiker)
-- ═══════════════════════════════════════════
CREATE TABLE IF NOT EXISTS filters (
  id            UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id       UUID REFERENCES profielen(id) ON DELETE CASCADE NOT NULL,
  naam          TEXT DEFAULT 'Mijn zoekopdracht',
  merk          TEXT,
  model         TEXT,
  brandstof     TEXT,
  transmissie   TEXT,
  prijs_min     INTEGER,
  prijs_max     INTEGER,
  jaar_min      INTEGER,
  km_max        INTEGER,
  actief        BOOLEAN DEFAULT TRUE,
  aangemaakt_op TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_filters_user   ON filters(user_id);
CREATE INDEX IF NOT EXISTS idx_filters_actief ON filters(actief);

-- ═══════════════════════════════════════════
-- STAP 4: Marktplaats IDs cache (gedeeld)
-- ═══════════════════════════════════════════
CREATE TABLE IF NOT EXISTS marktplaats_ids (
  id         INTEGER PRIMARY KEY DEFAULT 1,
  data       JSONB,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════
-- STAP 5: Row Level Security (RLS)
-- ═══════════════════════════════════════════
ALTER TABLE profielen ENABLE ROW LEVEL SECURITY;
ALTER TABLE filters ENABLE ROW LEVEL SECURITY;
ALTER TABLE advertenties ENABLE ROW LEVEL SECURITY;

-- Profielen: alleen eigen profiel
CREATE POLICY "profiel_select" ON profielen FOR SELECT USING (auth.uid() = id);
CREATE POLICY "profiel_update" ON profielen FOR UPDATE USING (auth.uid() = id);

-- Filters: alleen eigen filters
CREATE POLICY "filters_select" ON filters FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "filters_insert" ON filters FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "filters_update" ON filters FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "filters_delete" ON filters FOR DELETE USING (auth.uid() = user_id);

-- Advertenties: alleen eigen ads zien + service_role mag alles
CREATE POLICY "ads_select" ON advertenties FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "ads_update" ON advertenties FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "ads_insert_service" ON advertenties FOR INSERT WITH CHECK (true);
CREATE POLICY "ads_delete" ON advertenties FOR DELETE USING (auth.uid() = user_id);

-- ═══════════════════════════════════════════
-- STAP 6: View voor scraper (alle actieve filters + Telegram)
-- ═══════════════════════════════════════════
CREATE OR REPLACE VIEW v_scraper_filters AS
SELECT 
  f.*,
  p.telegram_token,
  p.telegram_chat_id,
  p.email as user_email
FROM filters f
JOIN profielen p ON p.id = f.user_id
WHERE f.actief = TRUE;

-- ═══════════════════════════════════════════
-- MIGRATIE: Als je al een bestaande tabel hebt
-- ═══════════════════════════════════════════
-- ALTER TABLE advertenties ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES profielen(id);
-- ALTER TABLE advertenties ADD COLUMN IF NOT EXISTS brandstof TEXT;
-- ALTER TABLE advertenties ADD COLUMN IF NOT EXISTS transmissie TEXT;
-- ALTER TABLE advertenties ADD COLUMN IF NOT EXISTS kenteken TEXT;
-- ALTER TABLE advertenties ADD COLUMN IF NOT EXISTS bekeken TEXT;
-- ALTER TABLE advertenties ADD COLUMN IF NOT EXISTS bewaard TEXT;
-- ALTER TABLE advertenties ADD COLUMN IF NOT EXISTS sinds TEXT;
-- ALTER TABLE advertenties ADD COLUMN IF NOT EXISTS notities TEXT;
-- DROP INDEX IF EXISTS advertenties_platform_externe_id_key;
-- ALTER TABLE advertenties ADD CONSTRAINT advertenties_user_platform_externe UNIQUE(user_id, platform, externe_id);
