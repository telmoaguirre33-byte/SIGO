import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import {createRoot} from "react-dom/client";
    import Lista from "./src/ListaPreciosManager";
    const productos = [100.55, 10, 80, 90].map((precio_venta,i) => ({
      id:String(i), nombre:"Producto QA "+i, codigo_interno:"QA-"+i, precio_venta,
      categoria:i===1?"Bebidas":"Almacén", marca:i===2?"B":"A", proveedor:i===3?"Sur":"Norte",
      costo_actual:5, margen_porcentaje:50
    }));
    window.calls=[];
    createRoot(document.querySelector("main")).render(<Lista empresaId="qa" productos={productos}
      puedeEditar={!window.reader} onUpdated={()=>{}} />);
  ` },
  bundle:true, write:false, jsx:"automatic",
  plugins:[{name:"qa", setup(b){
    b.onResolve({filter:/^\.\/supabase$/},()=>({path:"mock",namespace:"mock"}));
    b.onLoad({filter:/.*/,namespace:"mock"},()=>({contents:`
      const history=[];
      export const supabase={async rpc(name,args){
        if(args.p_accion==="historial")return {data:[...history]};
        window.calls.push(args);
        await new Promise(resolve=>setTimeout(resolve,100));
        if(args.p_accion==="aplicar")history.push({id:args.p_id,importe:args.p_importe,cantidad:1,fecha:new Date()});
        return {data:{cantidad:1}};
      }};
    `}));
  }}]
});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
try {
  for(const width of [1366,390]){
    const mobile=width===390;
    const page=await browser.newPage({viewport:{width,height:mobile?844:900},isMobile:mobile,hasTouch:mobile});
    page.setDefaultTimeout(4000);
    page.on("pageerror",console.error);
    await page.route("http://localhost/**",route=>route.fulfill({contentType:"text/html",body:"<html></html>"}));
    await page.goto("http://localhost/");
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main class="products-page"></main>');
    await page.addStyleTag({path:"src/index.css"});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const select=(id,v)=>page.selectOption("#"+id,v);
    await select("precio-operacion","importe");
    await page.fill("#importe","2,45");
    for(const [id,v,n] of [["categoria","Almacén",3],["marca","A",2],["proveedor","Norte",1]]){
      await select("precio-"+id,v);
      assert.equal(await page.locator("tbody tr").count(),n);
    }
    await select("precio-alcance","todos");
    assert.equal(await page.locator("tbody tr").count(),4);
    await select("precio-alcance","filtrados");
    const row=page.locator("tbody tr");
    assert.match(await row.innerText(),/100,55.*103,00/s);
    assert(await row.locator("td").last().isVisible());
    assert(await row.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    if(process.env.EVIDENCIA) await page.screenshot({path:process.env.EVIDENCIA+"/"+width+".png",fullPage:true});
    const button=page.getByText("Aplicar importe fijo",{exact:true});
    page.once("dialog",d=>d.dismiss());
    await (mobile?button.tap():button.click());
    assert.equal(await page.evaluate(()=>calls.length),0);
    await select("sentido","-1");
    await page.fill("#importe","101");
    assert(await button.isDisabled());
    await page.fill("#importe","2,45");
    assert.match(await row.innerText(),/98,10/);
    page.on("dialog",d=>d.accept());
    await button.evaluate(b=>{b.click();b.click()});
    await page.getByText(/Ajuste aplicado/).waitFor();
    const calls=await page.evaluate(()=>window.calls);
    assert.equal(calls.length,1);
    assert.equal(calls[0].p_importe,-2.45);
    assert.deepEqual(calls[0].p_productos,[{id:"0",precio:100.55}]);
    await page.locator("summary").click();
    await page.getByText("Revertir lote").click();
    await page.getByText(/Reversión realizada/).waitFor();
    assert.equal(await page.evaluate(()=>window.calls[1].p_id),calls[0].p_id);
    await select("precio-operacion","margen");
    await page.locator("#precio-margen").waitFor();
    await select("precio-operacion","redondeo");
    await page.locator("#precio-redondeo").waitFor();
    console.log("OK",width,"filtros, todos, vista previa, cancelar, negativos, doble clic, reversión, margen y redondeo");
    await page.close();
  }
} finally {await browser.close()}
