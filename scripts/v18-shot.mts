import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' as any });
for (const [name, vp] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]] as any) {
  const page = await browser.newPage();
  await page.setViewport(vp);
  await page.goto('file:///C:/Users/DELL/Desktop/NomosX-master/nx-withdraw-wt/scripts/v18-draft.html', { waitUntil: 'networkidle0' });
  await page.screenshot({ path: `scripts/v18-shot-${name}.png`, fullPage: true });
  await page.close();
  console.log(name, 'done');
}
await browser.close();
