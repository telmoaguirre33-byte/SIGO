// Run the real paginated reader and UI with synthetic data and no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright';

function setup() {
  const rows = Array.from({length:16641}, (_,i) => ({
    empresa_id:'qa', id:String(i), nombre:'Artículo '+i, categoria:i%2?'A':'B',
    marca:i>=16603?'Pinturas QA':'Marca', proveedor:'Proveedor', precio_venta:i<16390?105.01:6500
  }));
  window.calls = [];
  window.rpc = async (name,args) => {
    if (name==='consultar_productos_sigo') {
      const start = args.p_offset;
      return {data:structuredClone(rows.slice(start,start+args.p_limite))};
    }
    if (name!=='redondear_precios_venta_sigo') throw Error(name);
    const selected = args.p_precios_esperados;
    window.calls.push([args.p_empresa_id,args.p_redondeo,selected.length]);
    let actualizados=0;
    for (const {id,precio} of selected) {
      if (rows[id].precio_venta!==precio) throw Error('PRICE_CHANGED_REFRESH');
      const nuevo=Math.ceil(precio/args.p_redondeo)*args.p_redondeo;
      if (nuevo!==precio) actualizados++;
      rows[id].precio_venta=nuevo;
    }
    return {data:[{actualizados,sin_cambios:selected.length-actualizados,omitidos_sin_precio:0}]};
  };
}

const bundle = await build({
  stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ListaPreciosSection} from './src/SigoApp';
    (${setup.toString()})();
    const root=createRoot(document.querySelector('#root'));
    window.render=edit=>root.render(<ListaPreciosSection key={String(edit)} empresaId="qa" puedeEditar={edit}/>);
    window.render(true);`},
  bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  plugins:[{name:'isolated',setup(b){
    b.onResolve({filter:/GuardarCompraIA$/},()=>({path:'noop',namespace:'stub'}));
    b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export default function Stub(){return null}'}));
    b.onResolve({filter:/^\.\/supabase$/},()=>({path:'supabase',namespace:'qa'}));
    b.onLoad({filter:/.*/,namespace:'qa'},()=>({contents:`
      export const supabase={rpc(name,args){
        const result=window.rpc(name,args);
        result.abortSignal=()=>result;
        return result;
      }};`}));
    b.onLoad({filter:/\.css$/},()=>({contents:'',loader:'text'}));
  }}]
});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
  for (const filtered of [false,true]) for (const mobile of [false,true]) {
    const device=mobile?'celular':'pc';
    const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1366,height:900},isMobile:mobile,hasTouch:mobile});
    await page.route('**/*',route=>route.abort());
    page.on('pageerror',err=>console.error(err.message));
    page.setDefaultTimeout(8000);
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>');
    await page.addStyleTag({content:fs.readFileSync('src/index.css','utf8')+fs.readFileSync('src/don-benchmark.css','utf8')});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const button=page.locator('.form-actions .primary-button').first();
    await page.getByText('Elegí el redondeo',{exact:true}).waitFor();
    assert(await button.isDisabled());
    await page.selectOption('#precio-marca','Pinturas QA');
    await page.selectOption('#precio-redondeo','500');
    await page.getByText(/38 ya redondeados/).waitFor();
    await page.getByText(/filtrados ya son múltiplos de .*500/).waitFor();
    assert(await button.isDisabled());
    assert.deepEqual(await page.evaluate(()=>window.calls),[]);
    if(process.env.EVIDENCIA) await page.screenshot({animations:'disabled',path:process.env.EVIDENCIA+'/'+device+'-marca.png'});
    await page.selectOption('#precio-marca','');
    await page.selectOption('#precio-redondeo','100');
    await page.selectOption('#precio-categoria','A');
    assert.match(await button.innerText(),/8195/);
    await page.fill('#precio-buscar','ausente');
    assert(await button.isDisabled());
    await page.selectOption('#precio-alcance','todos');
    assert.match(await button.innerText(),/16390/);
    await page.fill('#precio-buscar','');
    if (filtered) await page.selectOption('#precio-alcance','filtrados');
    else await page.selectOption('#precio-categoria','');
    const activate=()=>mobile?button.tap():button.click();
    page.once('dialog',d=>d.dismiss());
    await activate();
    assert.deepEqual(await page.evaluate(()=>window.calls),[]);
    if(mobile) {
      assert(await page.locator('.sigo-price-list-compact').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await page.locator('.precio-nuevo-movil').first().waitFor();
      await button.evaluate(el=>el.scrollIntoView({block:'center'}));
    }
    if(process.env.EVIDENCIA) await page.screenshot({animations:'disabled',path:process.env.EVIDENCIA+'/'+device+'.png'});
    page.once('dialog',d=>d.accept());
    await activate();
    if (filtered) {
      await page.getByText(/Redondeo guardado: 8195/).waitFor();
      await page.getByText(/8320 ya redondeados/).waitFor();
      assert(await button.isDisabled());
      assert.deepEqual(await page.evaluate(()=>window.calls),[['qa',100,8320]]);
      await page.selectOption('#precio-categoria','B');
      assert.match(await button.innerText(),/8195/);
      console.log(device,'OK: 8320 filtrados, 8195 cambios, 8321 excluidos');
      await page.close();
      continue;
    }
    await page.getByText(/Redondeo guardado: 16390/).waitFor();
    await page.getByText(/16641 ya redondeados/).waitFor();
    assert(await button.isDisabled());
    assert.deepEqual(await page.evaluate(()=>window.calls),[['qa',100,16641]]);
    if(process.env.EVIDENCIA) await page.screenshot({animations:'disabled',path:process.env.EVIDENCIA+'/'+device+'-ok.png'});
    await page.evaluate(()=>window.render(false));
    await page.locator('#precio-buscar-consulta').waitFor();
    assert.equal(await button.count(),0);
    console.log(device, 'OK: filtros, cancelación, 16641 productos, 16390 cambios, recarga y consulta');
    await page.close();
  }
} finally { await browser.close(); }
