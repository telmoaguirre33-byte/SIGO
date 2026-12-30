// Verify the complete ID list independently of the UI filter implementation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright';

function setup() {
  const rows = Array.from({length:window.size}, (_,i) => ({
    id:String(i), empresa_id:'qa', categoria:i&1?'Rubro':'Otro',
    marca:i&2?'Marca':'Otra', proveedor:i&4?'Norte':'Sur',
    nombre:(i&8?'Llave térmica ':'Tuerca ')+i, codigo_interno:'termica-'+i,
    costo_actual:100, margen_porcentaje:5, precio_venta:i%7?105.01:200
  }));
  window.results=[];
  window.rpc=async (name,args)=>{
    if(name==='consultar_productos_sigo') return {data:rows.slice(args.p_offset,args.p_offset+args.p_limite)};
    if(args.p_accion==='historial') return {data:[]};
    const ids=args.p_producto_ids??(args.p_productos??args.p_precios_esperados).map(p=>p.id);
    const expected=rows.filter((_,i)=>(i&window.mask)===window.mask);
    const valid=ids.length===expected.length && ids.every((id,i)=>id===expected[i].id);
    const n=expected.filter(p=>p.precio_venta!==200).length;
    window.results.push({valid,name,count:ids.length,value:args.p_importe??args.p_margen_porcentaje??args.p_redondeo});
    return {data:{cantidad:ids.length,actualizados:args.p_producto_ids?ids.length:n,sin_cambios:ids.length-n,omitidos_sin_precio:0}};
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
async function run(size,mobile) {
  const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1366,height:900},isMobile:mobile,hasTouch:mobile});
  try {
    page.setDefaultTimeout(30000);
    page.on('dialog',d=>d.accept());
    page.on('pageerror',e=>console.error(e.message));
    await page.route('**/*',route=>route.request().url()==='http://localhost/'?
      route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'}):route.abort());
    await page.goto('http://localhost/');
    await page.evaluate(n=>window.size=n,size);
    await page.addStyleTag({content:fs.readFileSync('src/index.css','utf8')+fs.readFileSync('src/don-benchmark.css','utf8')});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const select=(key,value)=>page.selectOption('#precio-'+key,value);
    const button=page.locator('.form-actions .primary-button').first();
    await select('redondeo','100');
    await page.check('#precio-solo-nombre');
    await page.fill('#precio-buscar','inexistente');
    assert(await button.isDisabled());
    await page.fill('#precio-buscar','');
    let prev=0;
    const expected=new Int32Array(16), changes=new Int32Array(16);
    for(let mask=0;mask<16;mask++) for(let i=0;i<size;i++) if((i&mask)===mask){
      expected[mask]++;
      if(i%7) changes[mask]++;
    }
    const controls=[['categoria','Rubro'],['marca','Marca'],['proveedor','Norte'],['buscar','termica']];
    let calls=0;
    for(const [op,rpc,value] of [['redondeo','redondear_precios_venta_sigo',100],['importe','ajuste_importe_sigo',2.45],['margen','aplicar_margen_masivo_sigo',30]]){
      await select('operacion',op);
      // Gray code visits all 16 intersections with a single filter change per step.
      for(let k=0;k<16;k++){
        const mask=k^(k>>1);
        if(prev!==mask){
          const bit=Math.log2(prev^mask);
          const [key,v]=controls[bit];
          if(op==='redondeo' && (mask===1 || mask===3 || mask===6 || mask===12)) await select('alcance','todos');
          const val=mask&(1<<bit)?v:'';
          if(key==='buscar') await page.fill('#precio-buscar',val);
          else await select(key,val);
        }
        prev=mask;
        assert.equal(await page.inputValue('#precio-alcance'),'filtrados');
        assert.match(await page.locator('#precio-alcance option').first().innerText(),new RegExp('\\('+expected[mask]+'\\)'));
        if(op==='redondeo') assert.equal(await button.innerText(),`Aplicar redondeo (${changes[mask]} precios)`);
        if(![0,1,2,4,8,15].includes(mask)) continue;
        if(op==='importe') await page.fill('#importe','2,45');
        await page.evaluate(m=>window.mask=m,mask);
        if(process.env.EVIDENCIA && op==='redondeo' && mask===15 && size===50000)
          await page.screenshot({animations:'disabled',path:process.env.EVIDENCIA+'/'+(mobile?'celular':'pc')+'.png'});
        await (mobile?button.tap():button.click());
        await page.waitForFunction(n=>window.results.length===n && !document.querySelector('#precio-operacion').matches(':disabled'),++calls);
        assert.deepEqual(await page.evaluate(()=>window.results.at(-1)),{valid:true,name:rpc,count:expected[mask],value});
      }
    }
    console.log(size,mobile?'celular':'pc','OK: 48 selecciones y',calls,'envíos con ID y parámetros verificados');
  } finally {await page.close();}
}
try {
  for(const size of [9000,15000,50000]) await Promise.all([run(size,false),run(size,true)]);
} finally {await browser.close();}
