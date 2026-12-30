import { useEffect, useRef, useState } from "react";
import type { ProductoSigo } from "./productos";
import { supabase } from "./supabase";

type Lote = { id: string; importe: number; cantidad: number; fecha: string; revertido_en: string | null };
type Props = {
  empresaId: string;
  productos: ProductoSigo[];
  todos: boolean;
  ocupado: boolean;
  setOcupado: (valor: boolean) => void;
  onUpdated: () => void | Promise<void>;
};
const pesos = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });
const descripcion = (l: Lote) =>
  `${new Date(l.fecha).toLocaleString("es-AR")} · ${pesos.format(l.importe)} · ${l.cantidad} producto(s)`;

export default function AjusteImporte({ empresaId, productos, todos, ocupado, setOcupado, onUpdated }: Props) {
  const [valor, setValor] = useState("");
  const [signo, setSigno] = useState(1);
  const [pagina, setPagina] = useState(0);
  const [historial, setHistorial] = useState<Lote[] | null>([]);
  const [mensaje, setMensaje] = useState("");
  const bloqueo = useRef(false);

  useEffect(() => {
    if (ocupado) return;
    let vigente = true;
    supabase.rpc("ajuste_importe_sigo", { p_empresa_id: empresaId, p_accion: "historial" })
      .then(({ data, error }) => { if (vigente) setHistorial(error ? null : data); });
    return () => { vigente = false; };
  }, [empresaId, ocupado]);

  useEffect(() => {
    setPagina(0);
  }, [productos, todos]);

  const centavos = /^\d{1,10}([.,]\d{1,2})?$/.test(valor.trim())
    ? signo * Math.round(Number(valor.replace(",", ".")) * 100) : 0;
  const filas = productos.filter(p => p.categoria?.trim().toUpperCase() !== "NO_VENDIBLE").map(p => {
    const anterior = p.precio_venta;
    const nuevo = anterior == null ? NaN : Math.round(anterior * 100) + centavos;
    return { p, anterior, nuevo };
  });
  const cantidad = filas.length;
  const actual = Math.min(pagina, Math.max(0, Math.ceil(cantidad / 25) - 1));
  const problema = !cantidad ? "No hay productos vendibles en la selección."
    : cantidad > 50000 ? "El máximo por lote es 50.000 productos. Acotá los filtros."
    : !centavos ? "Ingresá un importe mayor a cero con hasta dos decimales."
    : filas.some(f => !Number.isSafeInteger(f.nuevo) || f.anterior == null || f.anterior < 0 || f.nuevo < 0)
      ? "Hay precios inválidos o negativos. Corregí el importe o la selección." : "";

  async function guardar(lote?: Lote) {
    if (ocupado || bloqueo.current || (!lote && problema)) return;
    const pregunta = lote
      ? `¿Revertir el lote completo del ${descripcion(lote)}? Se restaurarán los precios anteriores si no hubo cambios posteriores.`
      : `¿${signo > 0 ? "Sumar" : "Restar"} ${pesos.format(Math.abs(centavos) / 100)} por producto?\n${cantidad} productos · ${todos ? "Todos, sin aplicar filtros" : "Selección filtrada"}`;
    if (!window.confirm(pregunta)) return;
    bloqueo.current = true;
    setOcupado(true);
    setMensaje("");
    try {
      const { data, error } = await supabase.rpc("ajuste_importe_sigo", {
        p_empresa_id: empresaId,
        ...(lote ? { p_accion: "revertir", p_id: lote.id } : {
          p_accion: "aplicar", p_id: crypto.randomUUID(), p_importe: centavos / 100,
          p_productos: filas.map(({ p, anterior }) => ({ id: p.id, precio: anterior })),
        }),
      });
      if (error) {
        setMensaje(error.message.includes("FORBIDDEN") ? "No tenés permiso para ajustar precios."
          : "No se pudo confirmar el ajuste. Revisá el historial y los precios actualizados antes de reintentar.");
      } else {
        setMensaje(`${lote ? "Reversión realizada" : "Ajuste aplicado"} en ${data.cantidad} producto(s).`);
      }
      setValor("");
      await onUpdated();
    } catch {
      setMensaje("Verificá la conexión y recargá el historial antes de reintentar.");
    } finally {
      bloqueo.current = false;
      setOcupado(false);
    }
  }

  return <>
    <fieldset className="form-grid" disabled={ocupado} style={{ border: 0, padding: 0, minWidth: 0 }}>
      <div className="form-group"><label htmlFor="sentido">Operación</label>
        <select id="sentido" value={signo} onChange={e => { setSigno(Number(e.target.value)); setMensaje(""); }}>
          <option value="1">Sumar</option><option value="-1">Restar</option>
        </select>
      </div>
      <div className="form-group"><label htmlFor="importe">Importe por producto ($)</label>
        <input id="importe" inputMode="decimal" placeholder="0,00" value={valor}
          onChange={e => { setValor(e.target.value); setMensaje(""); }} />
      </div>
    </fieldset>
    <p><strong>{cantidad === 1 ? "1 producto vendible" : `${cantidad} productos vendibles`}</strong> · {todos ? "Todos, sin aplicar filtros" : "Selección filtrada"}</p>
    {cantidad < productos.length && <p>Se excluyen {productos.length - cantidad} productos no vendibles.</p>}
    {problema && <p role="alert" className={valor ? "form-error" : "barcode-help"}>{problema}</p>}
    {mensaje && <p role="status"><strong>{mensaje}</strong></p>}
    <div className="table-wrapper sigo-price-list-compact"><table className="products-table ajuste-importe">
      <thead><tr><th>Producto</th><th>Código</th><th>Anterior</th><th>Nuevo precio</th></tr></thead>
      <tbody>{filas.slice(actual * 25, actual * 25 + 25).map(({ p, anterior, nuevo }) =>
        <tr key={p.id}><td>{p.nombre}</td><td>{p.codigo_interno || "—"}</td>
          <td>{anterior == null ? "Sin precio" : pesos.format(anterior)}</td>
          <td><strong>{!centavos ? "—" : nuevo >= 0 ? pesos.format(nuevo / 100) : "Inválido"}</strong></td>
        </tr>)}</tbody>
    </table></div>
    {cantidad > 25 && <nav className="sigo-price-pagination">
      <button className="admin-button" disabled={!actual} onClick={() => setPagina(actual - 1)}>Anterior</button>
      Página {actual + 1} de {Math.ceil(cantidad / 25)}
      <button className="admin-button" disabled={(actual + 1) * 25 >= cantidad} onClick={() => setPagina(actual + 1)}>Siguiente</button>
    </nav>}
    <div className="form-actions"><button type="button" className="primary-button" disabled={ocupado || !!problema}
      onClick={() => void guardar()}>{ocupado ? "Procesando…" : "Aplicar importe fijo"}</button></div>
    <details style={{ marginTop: 16, cursor: "pointer" }}><summary>Historial y reversión · últimos 20 ajustes</summary>
      {!historial ? <p>No se pudo cargar el historial.</p> : !historial.length ? <p>Sin ajustes registrados.</p>
        : historial.map(l => <p key={l.id}>{descripcion(l)} {l.revertido_en ? " · Revertido" :
          <button className="admin-button" type="button" disabled={ocupado} onClick={() => void guardar(l)}>Revertir lote</button>}</p>)}
    </details>
  </>;
}
