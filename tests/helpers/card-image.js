'use strict';
const { chromium } = require('playwright');
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;padding:0;font-family:Arial,sans-serif}
.capture,.card{width:393px;height:393px}.card{display:flex;flex-direction:column;background:white}
.content{flex:1;display:flex;align-items:center;justify-content:center}
.bar{height:44px;flex:none;background:#223344;color:white;display:flex;align-items:center;padding:0 18px}
</style></head><body><div class="capture"><div class="card"><div class="content">Card geometry fixture</div><div class="bar">Demo</div></div></div></body></html>`;
let cached;
async function cardImage() {
  if (!cached) cached = (async () => {
    const browser = await chromium.launch({headless:true});
    try {
      const page = await browser.newPage({viewport:{width:393,height:393},deviceScaleFactor:4});
      await page.setContent(html);
      return {html,buffer:await page.locator('.capture').screenshot()};
    } finally { await browser.close(); }
  })();
  return cached;
}
module.exports = { cardImage, html };
