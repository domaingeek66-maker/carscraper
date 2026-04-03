import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage();
  await page.goto('https://www.marktplaats.nl/l/auto-s/volkswagen/');
  
  await page.waitForTimeout(2000);
  const cookieBtns = await page.$$('button:has-text("Accepteren"), button:has-text("Akkoord")');
  if (cookieBtns.length > 0) await cookieBtns[0].click();

  await page.waitForTimeout(1000);
  
  const spanAlle = await page.$$('span:has-text("Toon alle ")');
  console.log(`Found ${spanAlle.length} "Toon alle " spans`);
  if (spanAlle.length > 0) {
    for (const span of spanAlle) {
      const text = await span.innerText();
      if (text.toLowerCase().includes('modellen')) {
        console.log(`Clicking modal button: ${text}`);
        await span.click();
        break;
      }
    }
  } else {
    // try button
    const btnAlle = await page.$$('button:has-text("Toon alle ")');
    if (btnAlle.length > 0) {
      for (const btn of btnAlle) {
        const text = await btn.innerText();
         if (text.toLowerCase().includes('modellen')) {
           console.log(`Clicking modal button: ${text}`);
           await btn.click();
           break;
         }
      }
    }
  }
  
  await page.waitForTimeout(3000);
  
  // Extract all labels + hrefs in modal
  const links = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('a[href*="/auto-s/volkswagen/f/"]'))
      .map(a => a.href + ' | ' + a.innerText.replace(/\n|1|2|3|4|5|6|7|8|9|0|\(|\)/g, ' ').trim());
  });
  
  console.log(`\nLINKS HEAD (first 20):\n${links.slice(0, 20).join('\n')}`);
  console.log(`\nTotal links: ${links.length}`);
  
  // Close browser
  await browser.close();
})();
