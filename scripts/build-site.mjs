import { cpSync, copyFileSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
const out = "dist-site";
rmSync(out, { recursive:true, force:true });
mkdirSync(out);
for (const name of ["index.html","style.css","site.js","sitemap.xml"]) {
  copyFileSync("site/"+name,out+"/"+name);
}
mkdirSync(out+"/screenshots");
for (const name of ["overview", "logs", "runners"]) {
  const file = "/screenshots/" + name + ".png";
  copyFileSync("docs" + file, out + file);
}
cpSync("dist-demo",out+"/demo",{recursive:true});
copyFileSync("docs/social-preview.png",out+"/social-preview.png");
copyFileSync("public/favicon.svg",out+"/favicon.svg");
writeFileSync(out+"/.nojekyll","");
