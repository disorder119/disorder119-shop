import test from 'node:test';
import assert from 'node:assert/strict';
import edge,{publicPath,publicCatalog,seitenaufruf,erwischtProdukteAus} from './storefront-edge.js';

test('legacy product identities redirect to confirmed numbers and preserve language/query',async()=>{
  for(const [old,target] of [['/artikel/6184/','/artikel/181/'],['/artikel/9429/','/artikel/69/'],['/en/artikel/9472/?from=archive','/en/artikel/123/?from=archive'],['/fr/artikel/6241.html','/fr/artikel/238/']]) {
    let calls=0;const r=await edge.fetch(new Request('https://disorder119.com'+old),{},{},async()=>{calls++;return new Response('bad');});
    assert.equal(r.status,301);assert.equal(r.headers.get('Location'),'https://disorder119.com'+target);assert.equal(calls,0);
  }
});
test('canonical numbers are served without redirect loops; unknown legacy IDs retain identity',async()=>{
  for(const path of ['/artikel/181/','/artikel/238/','/artikel/9374/']) {
    const r=await edge.fetch(new Request('https://disorder119.com'+path),{},{},async()=>new Response('original'));
    assert.equal(r.status,200);assert.equal(await r.text(),'original');
  }
});

test('publication allows real shop, language, image, PWA and Apple Pay paths',()=>{
  for(const path of ['/','/en/','/fr/agb/','/artikel/119/index.html','/artikel/119.html','/kasse/','/assets/img/test/0.webp','/assets/legal-content.js','/manifest.webmanifest','/.well-known/apple-developer-merchantid-domain-association','/.well-known/security.txt','/feed/google-merchant.xml','/feed/google-merchant-en.xml']) assert.equal(publicPath(path),true,path);
  for(const path of ['/feed/','/feed/google-merchant.json','/feed/x/y.xml']) assert.equal(publicPath(path),false,path);
});
test('publication allows the generated brand pages and the brand overview',()=>{
  for(const path of ['/designer/sneaker/','/en/designer/schwarze-jacken/index.html']) assert.equal(publicPath(path),true,path);
  for(const path of ['/designer/','/designer/Sneaker/','/designer/sneaker/extra/']) assert.equal(publicPath(path),false,path);
  for(const path of ['/neu/','/en/unter-100/','/unter-200/index.html','/vintage-archive-shop/','/marke/prada/jacken/','/fr/marke/y-3/schuhe/index.html']) assert.equal(publicPath(path),true,path);
  for(const path of ['/unter-300/','/marke/prada/jacken/extra/','/marke/prada/prada/','/neu/extra/']) assert.equal(publicPath(path),false,path);
  for(const path of ['/damen/','/herren/','/damen/jacken/','/en/herren/schuhe/','/fr/damen/index.html','/damen/roecke/index.html']) assert.equal(publicPath(path),true,path);
  for(const path of ['/damen/prada/','/damen/jacken/extra/','/kinder/','/damen/Jacken/']) assert.equal(publicPath(path),false,path);
  for(const path of ['/marken/','/marken/index.html','/en/marken/','/marke/prada/','/marke/jean-paul-gaultier/index.html','/en/marke/y-3/','/fr/marke/dsquared2/','/marke/prada']) assert.equal(publicPath(path),true,path);
  for(const path of ['/marke/','/marke/Prada/','/marke/prada/extra/','/marke/-prada/','/marke/prada-/','/marke/a.b/','/marke/..%2f/','/marken/prada/','/marke/'+'a'.repeat(61)+'/','/config/marken-texte.json','/scripts/markenseiten.py']) assert.equal(publicPath(path),false,path);
});
test('publication rejects backend sources, drafts metadata, configuration and traversal',()=>{
  for(const path of ['/shop-worker/worker.js','/shop-worker/wrangler.toml','/.git/config','/config/shop-config.json','/data/catalog-taxonomy-report.json','/admin/index.html','/scripts/example.py','/assets/a.test.js','/assets/%252e%252e/secret.js','/assets/a\\b.js']) assert.equal(publicPath(path),false,path);
});
test('crawlable catalog routes stay inside the fixed public category and pagination schema',()=>{
  for(const path of ['/katalog/','/en/katalog/index.html','/fr/katalog/seite/10/','/katalog/kategorie/objects/','/en/katalog/kategorie/jackets/seite/2/index.html']) assert.equal(publicPath(path),true,path);
  for(const path of ['/katalog/private.json','/katalog/kategorie/internal/','/katalog/seite/1/','/katalog/seite/0/','/katalog/seite/-2/','/katalog/seite/02/','/katalog/seite/2/private','/katalog/kategorie/jackets/test.js','/katalog/kategorie/../config/']) assert.equal(publicPath(path),false,path);
});
test('internal checkout fixture is absent from public routes and raw-catalog projections',async()=>{
  for(const path of ['/artikel/9999/','/artikel/9999.html','/en/artikel/9999/index.html','/fr/artikel/9999/']) {
    assert.equal(publicPath(path),false,path);
    let calls=0;
    const response=await edge.fetch(new Request('https://disorder119.com'+path),{},{},async()=>{calls++;return new Response('fixture');});
    assert.equal(response.status,404);assert.equal(calls,0);
  }
  assert.deepEqual(publicCatalog([{id:9999,public_status:'SOLD',title:'internal'},{id:'9999',public_status:'AVAILABLE'},{id:7,public_status:'AVAILABLE',title_fr:'Veste bleue',color_fr:'bleu'}]),[{id:7,public_status:'AVAILABLE',title_fr:'Veste bleue',color_fr:'bleu'}]);
});
test('only public records and approved simple fields leave the origin',()=>{
  assert.deepEqual(publicCatalog([{id:1,public_status:'AVAILABLE',title:'A',purchase_price:20,nested:{private:1},gallery:['assets/a.webp']},{id:2,public_status:'DRAFT',title:'Hidden'},{id:3,public_status:'SOLD',title:{private:1}}]),[{id:1,public_status:'AVAILABLE',title:'A',gallery:['assets/a.webp']},{id:3,public_status:'SOLD'}]);
  assert.deepEqual(publicCatalog([{id:4,public_status:'AVAILABLE',title:'Jacke',title_fr:'veste',color_fr:'noir',private_note:'hidden'}]),[{id:4,public_status:'AVAILABLE',title:'Jacke',title_fr:'veste',color_fr:'noir'}]);
});
test('photo brightness for the light view reaches the browser',()=>{
  // foto_hell (build_site.py) steuert die Aufhellung je Foto in der hellen Ansicht.
  assert.deepEqual(publicCatalog([{id:7,public_status:'AVAILABLE',foto_hell:1.25,taxonomy_reviewed:true}]),[{id:7,public_status:'AVAILABLE',foto_hell:1.25}]);
});
test('static body is preserved and payment-compatible security headers are present',async()=>{
  const html='<html><script>window.publicConfig={}</script><p>Shop</p></html>';
  const response=await edge.fetch(new Request('https://disorder119.com/kasse/'),{}, {},async()=>new Response(html,{headers:{'Content-Type':'text/html'}}));
  assert.equal(await response.text(),html);
  assert.match(response.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
  assert.match(response.headers.get('Content-Security-Policy'),/paypal/);
  assert.equal(response.headers.get('Content-Security-Policy-Report-Only'),null);
  assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  assert.match(response.headers.get('Permissions-Policy'),/payment=\(self/);
});
test('public catalog HEAD and conditional requests cannot resurrect raw drafts',async()=>{
  let seen;
  const response=await edge.fetch(new Request('https://disorder119.com/data/items.json',{method:'HEAD',headers:{'If-None-Match':'old-private'}}),{},{},async req=>{seen=req;return new Response(JSON.stringify([{id:1,public_status:'DRAFT'}]));});
  assert.equal(seen.method,'GET');assert.equal(seen.headers.has('If-None-Match'),false);
  assert.equal(await response.text(),'');assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'no-store');
});
test('blocked paths never reach the origin and writes never reach static hosting',async()=>{
  let calls=0;
  const fetch=async()=>{calls++;return new Response('bad');};
  assert.equal((await edge.fetch(new Request('https://disorder119.com/shop-worker/worker.js'),{},{},fetch)).status,404);
  assert.equal((await edge.fetch(new Request('https://disorder119.com/',{method:'POST'}),{},{},fetch)).status,405);
  assert.equal(calls,0);
});

const IPHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const seite=(path,headers={},method='GET')=>new Request('https://disorder119.com'+path,{method,headers:{'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document','User-Agent':IPHONE,'CF-Connecting-IP':'203.0.113.7',...headers}});
const zaehler=(antwort=()=>new Response(null,{status:204}))=>{
  const gesendet=[],laeuft=[];
  return {gesendet,laeuft,env:{BESUCH:{fetch:async(url,init)=>{gesendet.push({url,body:JSON.parse(init.body)});return antwort();}}},ctx:{waitUntil:p=>laeuft.push(p)}};
};
const html=async()=>new Response('<html><p>Shop</p></html>',{headers:{'Content-Type':'text/html'}});
test('real page views reach the shop Worker after the page, also while the shop is locked',async()=>{
  const z=zaehler();
  const response=await edge.fetch(seite('/artikel/119/',{Referer:'https://l.instagram.com/'}),z.env,z.ctx,html);
  assert.equal(response.status,200);assert.equal(await response.text(),'<html><p>Shop</p></html>');
  await Promise.all(z.laeuft);
  const aufrufe=()=>z.gesendet.filter(g=>g.url.endsWith('/intern/seitenaufruf'));
  assert.equal(aufrufe().length,1);
  assert.equal(aufrufe()[0].url,'https://storefront.intern/intern/seitenaufruf');
  assert.deepEqual(aufrufe()[0].body,{p:'/artikel/119/',r:'https://l.instagram.com/',ua:IPHONE,ip:'203.0.113.7',land:'',sl:'',us:'',uc:'',asn:0,netz:''});
  await edge.fetch(seite('/'),z.env,z.ctx,async()=>new Response(null,{status:304}));
  await Promise.all(z.laeuft);
  assert.equal(aufrufe().length,2,'revalidated page still counts');
});
test('assets, data, prefetch, bots, privacy signals, objection cookie, errors and HEAD are never counted',async()=>{
  const z=zaehler();
  const nicht=[
    seite('/assets/app.js',{'Sec-Fetch-Dest':'script','Sec-Fetch-Mode':'no-cors'}),
    seite('/robots.txt'),seite('/manifest.webmanifest'),
    seite('/',{'Sec-Purpose':'prefetch;prerender'}),seite('/',{Purpose:'prefetch'}),
    seite('/',{'Sec-GPC':'1'}),seite('/',{DNT:'1'}),
    seite('/',{Cookie:'a=b; d119_nicht_zaehlen=1'}),
    seite('/',{},'HEAD'),
    new Request('https://disorder119.com/',{headers:{'User-Agent':'curl/8.0'}}),
    seite('/',{'Sec-Fetch-Dest':'iframe'}),
  ];
  for(const req of nicht) await edge.fetch(req,z.env,z.ctx,html);
  await edge.fetch(seite('/artikel/999999/'),z.env,z.ctx,async()=>new Response('fehlt',{status:404}));
  await Promise.all(z.laeuft);
  assert.equal(z.gesendet.filter(g=>g.url.endsWith('/intern/seitenaufruf')).length,0);
  assert.equal(seitenaufruf(seite('/',{Cookie:'d119_nicht_zaehlen=0'}),new URL('https://disorder119.com/'),200).p,'/');
});
test('a failing or missing visit counter never breaks the page',async()=>{
  const kaputt={BESUCH:{fetch:()=>{throw new Error('weg');}}};
  let response=await edge.fetch(seite('/'),kaputt,{waitUntil(){}},html);
  assert.equal(response.status,200);
  const abgelehnt=zaehler(()=>{throw new Error('weg');});
  response=await edge.fetch(seite('/'),abgelehnt.env,abgelehnt.ctx,html);
  await Promise.all(abgelehnt.laeuft);
  assert.equal(response.status,200);
  response=await edge.fetch(seite('/'),{},{},html);
  assert.equal(response.status,200);
});

test('plain http is redirected to https before anything else',async()=>{
  let calls=0;
  const response=await edge.fetch(new Request('http://disorder119.com/artikel/119/?a=1'),{},{},async()=>{calls++;return new Response('x');});
  assert.equal(response.status,301);assert.equal(response.headers.get('Location'),'https://disorder119.com/artikel/119/?a=1');assert.equal(calls,0);
  assert.match(response.headers.get('Strict-Transport-Security'),/max-age/);
});
test('an unknown address gets the designed 404 page without asking the origin',async()=>{
  let calls=0;
  const response=await edge.fetch(new Request('https://disorder119.com/gibtsnicht/'),{},{},async()=>{calls++;return new Response('x');});
  assert.equal(response.status,404);assert.equal(calls,0);
  assert.match(response.headers.get('Content-Type'),/text\/html/);
  const body=await response.text();assert.match(body,/<html lang="de">/);assert.match(body,/Seite nicht gefunden/);assert.match(body,/href="\/"/);
  const kopf=await edge.fetch(new Request('https://disorder119.com/gibtsnicht/',{method:'HEAD'}),{},{},async()=>{calls++;return new Response('x');});
  assert.equal(kopf.status,404);assert.equal(await kopf.text(),'');assert.equal(calls,0);
});

// Liefergebiet: dezenter Hinweis fuer Laender ausserhalb Europa/USA, sonst Seite unveraendert.
const ausLand=(path,country,headers={},cf={})=>{const r=new Request('https://disorder119.com'+path,{headers:{'User-Agent':IPHONE,...headers}});if(country!==undefined)Object.defineProperty(r,'cf',{value:{country,...cf}});return r;};
const seiteMitBody=async()=>new Response('<!DOCTYPE html><html lang="de"><head><title>A</title></head><body class="kasse-seite"><main>Shop</main></body></html>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
test('Besucher ausserhalb Europa/USA sehen oben den Hinweis zum Liefergebiet',async()=>{
  for (const [land,pfad,sprache,text] of [['JP','/','en','We currently ship to Europe and the USA only.'],['SA','/en/artikel/119/','en','We currently ship to Europe and the USA only.'],['MA','/fr/faq/','fr','Nous livrons uniquement en Europe et aux États-Unis.'],['CA','/kasse/','en','We currently ship to Europe and the USA only.']]) {
    const r=await edge.fetch(ausLand(pfad,land),{},{},seiteMitBody);
    const body=await r.text();
    assert.equal(r.status,200,land);
    assert.ok(body.indexOf('<body class="kasse-seite"><div class="d119-liefergebiet" role="note"')>0,land+': direkt hinter <body>');
    assert.match(body,/<div class="d119-liefergebiet" role="note" style="[^"]*"><span lang="/,land+': style-Attribut sauber geschlossen');
    assert.match(body,new RegExp('<span lang="'+sprache+'"(?: style="[^"]*")?>'+text.replace(/\./g,'\\.')+'</span>'),land);
    assert.equal(r.headers.get('Cache-Control'),'no-store','nie fuer andere Besucher zwischengespeichert');
    assert.doesNotMatch(body.match(/<div class="d119-liefergebiet"[\s\S]*?<\/div>/)[0],/<script/i);
  }
  assert.match(await (await edge.fetch(ausLand('/','JP'),{},{},seiteMitBody)).text(),/<span lang="de" style="[^"]*">Wir versenden nur nach Europa und in die USA\.<\/span>/,'deutsche Seite: zusaetzlich deutsch');
});
test('Europa, USA, unbekannte Laender und Bots bekommen keinen Hinweis',async()=>{
  const ohne='<!DOCTYPE html><html lang="de"><head><title>A</title></head><body class="kasse-seite"><main>Shop</main></body></html>';
  for (const land of ['DE','AT','FR','PL','GB','CH','NO','UA','RS','XK','US','XX','T1','',undefined]) {
    const r=await edge.fetch(ausLand('/',land),{},{},seiteMitBody);
    assert.equal(await r.text(),ohne,String(land));
  }
  const bot=await edge.fetch(ausLand('/','JP',{'User-Agent':'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'},{asn:15169}),{},{},seiteMitBody);
  assert.doesNotMatch(await bot.text(),/d119-liefergebiet/);
  // Gefaelschte Googlebot-Kennung aus einem Rechenzentrum ist kein Bot.
  const falsch=await edge.fetch(ausLand('/','JP',{'User-Agent':'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'},{asn:16276}),{},{},seiteMitBody);
  assert.match(await falsch.text(),/d119-liefergebiet/);
  // Keine Laender-Sperre dafuer: Asien bleibt erreichbar.
  for (const land of ['JP','CN','SG','SA']) assert.equal((await edge.fetch(ausLand('/',land),{},{},seiteMitBody)).status,200,land);
});

test('erwischt product list: only available pieces with cut-out thumb, one per brand, safe fields',()=>{
  const roh=[
    {public_status:'AVAILABLE',brand:'Prada',title:'Prada A',title_en:'Prada A EN',price:120,article:'1',grid_image:'assets/img/a/thumbs/0.webp',product_type:'Sneakers'},
    {public_status:'AVAILABLE',brand:'Prada',title:'Prada B',price:99,article:'2',grid_image:'assets/img/b/thumbs/0.webp'}, // zweite Prada -> entfaellt
    {public_status:'SOLD',brand:'Dior',title:'Dior verkauft',price:80,article:'3',grid_image:'assets/img/c/thumbs/0.webp'}, // nicht verfuegbar
    {public_status:'AVAILABLE',brand:'Balmain',title:'Balmain X',price:250,article:'4',grid_image:'assets/img/d/thumbs/0.webp',product_type:'Jacket'},
    {public_status:'AVAILABLE',brand:'NoBild',title:'ohne Bild',price:10,article:'5'}, // kein grid_image
    null,
  ];
  const liste=erwischtProdukteAus(roh);
  assert.deepEqual(liste.map(p=>p.marke),['Prada','Balmain']);
  assert.equal(liste[0].titelEn,'Prada A EN');
  assert.equal(liste[1].titelEn,'Balmain X'); // faellt auf title zurueck
  assert.equal(liste[0].bild,'assets/img/a/thumbs/0.webp');
  assert.deepEqual(erwischtProdukteAus(null),[]);
  assert.deepEqual(erwischtProdukteAus('x'),[]);
});

const ping=(daten,headers={})=>new Request('https://disorder119.com/_seitenaufruf',{method:'POST',body:typeof daten==='string'?daten:JSON.stringify(daten),
  headers:{'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'no-cors','Origin':'https://disorder119.com','User-Agent':IPHONE,'CF-Connecting-IP':'198.51.100.4','Content-Type':'text/plain;charset=UTF-8',...headers}});
test('bfcache/prefetch ping counts once in the same counter with the same exceptions',async()=>{
  const z=zaehler();
  let origin=0;
  const nieUrsprung=async()=>{origin++;return new Response('x');};
  let response=await edge.fetch(ping({u:'/en/artikel/119/?utm_source=instagram',r:'https://disorder119.com/en/',a:'vorab'}),z.env,z.ctx,nieUrsprung);
  assert.equal(response.status,204);
  await Promise.all(z.laeuft);
  const aufrufe=()=>z.gesendet.filter(g=>g.url.endsWith('/intern/seitenaufruf'));
  assert.deepEqual(aufrufe()[0].body,{p:'/en/artikel/119/',r:'https://disorder119.com/en/',ua:IPHONE,ip:'198.51.100.4',land:'',sl:'',us:'instagram',uc:'',asn:0,netz:''});
  // Zurueck/Vor ohne verweisende Seite gilt als Aufruf innerhalb des Shops; Dublette binnen 3 s faellt weg.
  await edge.fetch(ping({u:'/',a:'zurueck'}),z.env,z.ctx,nieUrsprung);
  await edge.fetch(ping({u:'/',a:'zurueck'}),z.env,z.ctx,nieUrsprung);
  await Promise.all(z.laeuft);
  assert.equal(aufrufe().length,2);
  assert.equal(aufrufe()[1].body.r,'https://disorder119.com/');
  const nicht=[
    ping({u:'/kasse/'},{'Sec-Fetch-Site':'cross-site'}),ping({u:'/x/'},{}),ping({u:'https://evil.example/'}),
    ping({u:'/assets/app.js'}),ping({u:'/data/catalog.json'}),ping({u:'/robots.txt'}),
    ping({u:'/artikel/5/'},{'Sec-GPC':'1'}),ping({u:'/artikel/6/'},{DNT:'1'}),ping({u:'/artikel/7/'},{Cookie:'d119_nicht_zaehlen=1'}),
    ping({u:'/artikel/8/'},{Origin:'https://evil.example'}),ping('kein json'),ping({u:'/artikel/9/',r:'x'.repeat(2000)}),
    ping({u:'/artikel/10/'},{'User-Agent':'Googlebot/2.1 (+http://www.google.com/bot.html)'}),
  ];
  for(const req of nicht) assert.equal((await edge.fetch(req,z.env,z.ctx,nieUrsprung)).status,204);
  await Promise.all(z.laeuft);
  assert.equal(aufrufe().length,2);
  assert.equal((await edge.fetch(new Request('https://disorder119.com/_seitenaufruf'),z.env,z.ctx,nieUrsprung)).status,405);
  assert.equal(origin,0,'der Ping erreicht nie die statischen Dateien');
});
test('Teilen-Text: /_land nennt nur das Land, nie gecacht, ohne Herkunftsabruf',async()=>{
  let origin=0;
  const holen=async()=>{origin++;return new Response('x');};
  const anfrage=(country,method='GET')=>{const r=new Request('https://disorder119.com/_land',{method,headers:{'User-Agent':IPHONE}});Object.defineProperty(r,'cf',{value:country===undefined?undefined:{country}});return r;};
  const fr=await edge.fetch(anfrage('fr'),{},{},holen);
  assert.equal(fr.status,200);
  assert.deepEqual(await fr.json(),{land:'FR'});
  assert.match(fr.headers.get('Cache-Control'),/no-store/);
  assert.deepEqual(await (await edge.fetch(anfrage(undefined),{},{},holen)).json(),{land:''});
  assert.deepEqual(await (await edge.fetch(anfrage('<x>'),{},{},holen)).json(),{land:''});
  assert.equal((await edge.fetch(anfrage('DE','POST'),{},{},holen)).status,405);
  assert.equal(origin,0,'kein Abruf beim Ursprung');
});
