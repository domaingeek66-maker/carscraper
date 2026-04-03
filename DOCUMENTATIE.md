# 🚗 Car Scraper SaaS: Project Documentatie & Kennisbank

Dit document bevat een overzicht van de gebruikte tactieken, de logica achter de code en de lessen die we tijdens dit project hebben geleerd.

---

## 🏗️ 1. Architectuur in een Notendop

Het systeem bestaat uit drie hoofdcomponenten die samenwerken via een centrale database:

1.  **De Scraper (`scraper.js`):** Een Node.js script dat elke 3 minuten (via `node-cron`) de nieuwste advertenties ophaalt van Marktplaats en AutoScout24 (NL & DE).
2.  **De Database (Supabase):** Slaat alle unieke advertenties op, inclusief verrijkte data zoals kentekens, brandstoftype en transmissie.
3.  **Het Dashboard (`dashboard-server.js` & `index.html`):** Een Express-server die een moderne frontend serveert met realtime updates.

---

## 🧠 2. Gebruikte Tactieken & Code Logica

### A. "Deep Scrape" & Meta-data Extractie
In plaats van alleen de lijstpagina te bekijken, voert de scraper een "Deep Scrape" uit op elke *nieuwe* advertentie.
- **Marktplaats:** We gebruiken `playwright` om op de advertentiepagina specifieke kenmerken uit de "Basis" en "Motor" tabellen te plukken (zoals Kenteken, Brandstof, Transmissie).
- **AutoScout24:** Hier gebruiken we een slimmere tactiek: in plaats van de DOM te parsen, lezen we het `window.__NEXT_DATA__` JSON-object uit van de pagina. Dit bevat alle technische details (zoals de `licensePlate`, `interaction` stats en `favorites`) direct in een betrouwbaar formaat.

### B. Realtime Dashboard (Server-Sent Events)
Om het dashboard "levend" te maken zonder zware Socket.io bibliotheken, hebben we **Server-Sent Events (SSE)** gebruikt:
1.  De server luistert via Supabase Realtime naar `INSERT` events op de `advertenties` tabel.
2.  Zodra een nieuwe auto wordt gevonden, stuurt de server een signaal naar alle openstaande dashboard-vensters via de `/api/updates` stream.
3.  Het dashboard injecteert de nieuwe auto direct bovenaan de lijst met een soepele animatie.

### C. Performance & Stealthe (AdBlocker)
Scrapen kan traag zijn door advertenties en trackers op de autowebsites.
- We hebben een **lightweight AdBlocker** ingebouwd die requests naar Google Ads, Facebook en Analytics domeinen blokkeert. Dit versnelt het laden van pagina's met wel 2x.
- We gebruiken de `StealthPlugin` om detectie door anti-bot systemen te verminderen.

### D. Mobiele Optimalisatie (Telegram)
Voor een premium ervaring op de telefoon hebben we de Telegram-berichten geperfectioneerd:
- **`sendPhoto`:** We sturen de hoofdafbeelding van de auto direct mee als hoofdbestand, zodat je meteen ziet wat voor auto het is.
- **Inline Buttons:** Geen rommelige blauwe tekstlinks meer, maar strakke knoppen voor "Advertentie" en "Check Kenteken".
- **Short Labels:** We gebruiken korte platformnamen (MP, AS NL, AS DE) om ruimte te besparen op smalle schermen.

---

## 📈 3. Geleerde Lessen (Best Practices)

1.  **Lazy Loading:** Afbeeldingen op Marktplaats en AutoScout laden pas als je erlangs scrollt. Daarom hebben we **automatisch scrollen** toegevoegd aan de scraper voordat hij de data extraheert (`window.scrollBy`).
2.  **Views vs Tables:** We hebben geleerd dat Supabase Realtime alleen werkt op echte tabellen, niet op SQL Views. Luister daarom altijd naar de bron-tabel (`advertenties`).
3.  **Error Handling:** Bij het sturen van foto's naar Telegram kan een URL soms ongeldig zijn. We hebben een "fallback" logica ingebouwd die het bericht dan als gewone tekst stuurt, zodat je nooit een melding mist.
4.  **Database Indexing:** Door `externe_id` uniek te maken in Supabase, voorkomen we dat dezelfde auto dubbel in je dashboard of Telegram komt.

---

## 🛠️ 4. Onderhoudstips

- **Marktplaats IDs:** Als de URLs van Marktplaats veranderen, draai dan het **Discovery Script** via het dashboard. Dit haalt de nieuwste interne categorie-nummers live op.
- **Configuratie:** Alle filters en instellingen (zoals `maxConcurrent` browsers) kunnen live in het dashboard worden aangepast zonder dat je de code hoeft in te duiken.

---
*Gemaakt door Antigravity met passie voor auto's en code.* 🚗💨
