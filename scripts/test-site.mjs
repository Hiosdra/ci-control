import { chromium, expect } from "@playwright/test";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
const browser=await chromium.launch({channel:process.env.CI_BROWSER || undefined});
const base="https://test.invalid/ci-control/";
try {
for(const width of [1440,390,320]){
  const page=await browser.newPage({viewport:{width,height:900},reducedMotion:width===1440?"no-preference":"reduce"});
  await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{
    writeText:async text=>{window.copied=text}
  }}));
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(!url.startsWith(base)){errors.push(url);return route.abort()}
    const path=url.slice(base.length);
    return route.fulfill({path:resolve("dist-site",path+(url.endsWith("/")?"index.html":""))});
  });
  await page.goto(base);
  await expect(page.locator("#preview img")).toHaveJSProperty("naturalWidth",1520);
  await page.screenshot({path:resolve(tmpdir(),"landing-"+width+".png")});
  await page.locator("#copy").click();
  expect(await page.evaluate(()=>window.copied)).toBe("npx ci-control");
  for(const name of ["logs","runners","overview"]){
    await page.locator('[data-id="'+name+'"]').click();
    await expect(page.locator("#preview")).toHaveAttribute("href","screenshots/"+name+".png");
    await page.locator("#preview img").evaluate(img=>img.decode());
  }
  await page.getByText("Do I need Docker?").click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  await page.locator(".cta").click();
  await expect(page.locator(".pr-row").first()).toBeVisible();
  expect(errors).toEqual([]);
  console.log("Site passed",width);
  await page.close();
}
}finally{await browser.close()}
