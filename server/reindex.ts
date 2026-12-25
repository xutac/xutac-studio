import { catalog, writeIndex } from "./catalog";
import { root } from "./storage";
const data = catalog();
writeIndex(data);
console.log(root + "/library/index.json");
for (const warning of data.warnings) console.warn(warning);
