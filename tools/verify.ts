import { unverifiedCitations } from "../src/lawbase";
import { SERVICES } from "../src/catalog";
let n = 0, bad = 0;
for (const s of SERVICES as any[]) {
  for (const b of s.basis || []) {
    n++;
    const u = unverifiedCitations(b);
    if (u.length) { bad++; console.log("BAD:", b, "->", JSON.stringify(u.map(x=>x.act+" ст."+x.article))); }
  }
}
console.log("basis всего:", n, "нераспознанных строк:", bad);
