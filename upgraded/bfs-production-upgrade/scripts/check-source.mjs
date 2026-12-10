import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
const roots=['src','netlify/functions'];
const files=[];
async function walk(dir){for(const item of await readdir(dir,{withFileTypes:true})){const full=join(dir,item.name);if(item.isDirectory())await walk(full);else if(/\.(jsx?|mjs)$/.test(item.name))files.push(full);}}
for(const root of roots)await walk(root);
let failed=false;
for(const file of files){const content=await readFile(file,'utf8');if(content.includes('neeraj:{password')||content.includes('csc123')){console.error(`Demo credential literal remains in ${file}`);failed=true;}}
if(failed)process.exit(1);
console.log(`Scanned ${files.length} source files. No demo credential literals found.`);
