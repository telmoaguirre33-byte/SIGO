import { useEffect, useMemo, useState } from "react";
import {
  validarReadinessSigoAdministracion,
  type OperationalReadinessResult,
} from "./operationalReadiness";
import { supabase } from "./supabase";
import AdminNotifications from "./AdminNotifications";

type EmpresaMatriz = {
  empresa_id: string;
  nombre: string;
  razon_social: string | null;
  cuit: string | null;
  activa: boolean;
  motivo: string | null;
  vence: string | null;
  vencida: boolean;
  created_at: string;
  owner_email: string | null;
  owner_telefono: string | null;
  trial_started_at: string;
  usuarios_activos: number;
  administradores: number;
  vendedores: number;
  depositos: number;
  clientes_portal: number;
  soporte_activo: boolean;
  busqueda_ean_habilitada?: boolean;
  lector_celular_habilitado?: boolean;
  mayorista_habilitado?: boolean;
};

type Resumen = {
  empresas_total: number;
  empresas_activas: number;
  empresas_suspendidas: number;
  usuarios_activos: number;
  clientes_portal: number;
};

type Props = {
  onOpenEmpresa: (empresaId: string) => Promise<void> | void;
};

const resumenVacio: Resumen = {
  empresas_total: 0,
  empresas_activas: 0,
  empresas_suspendidas: 0,
  usuarios_activos: 0,
  clientes_portal: 0,
};

function normalizarNumero(valor: unknown): number {
  const numero = Number(valor ?? 0);
  return Number.isFinite(numero) ? numero : 0;
}

export default function MatrizAdmin({ onOpenEmpresa }: Props) {
  const [empresas, setEmpresas] = useState<EmpresaMatriz[]>([]);
  const [resumen, setResumen] = useState<Resumen>(resumenVacio);
  const [busqueda, setBusqueda] = useState("");
  const [fechaInicio, setFechaInicio] = useState("");
  const [fechaVencimiento, setFechaVencimiento] = useState("");
  const [loading, setLoading] = useState(true);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [readiness, setReadiness] = useState<OperationalReadinessResult | null>(null);
  const [mayoristaDisponible, setMayoristaDisponible] = useState(false);
  const [mayoristaError, setMayoristaError] = useState("");
  const [readinessLoading, setReadinessLoading] = useState(false);

  async function cargar() {
    setLoading(true);
    setError("");
    try {
      const [resumenResp, empresasResp, mayoristaResp, accesosResp] = await Promise.all([
        supabase.rpc("matriz_resumen_sigo"),
        supabase.rpc("matriz_listar_empresas_sigo"),
        supabase.rpc("matriz_listar_mayorista_modulos_sigo"),
        supabase.rpc("matriz_accesos_sigo"),
      ]);
      if (resumenResp.error) throw resumenResp.error;
      if (empresasResp.error) throw empresasResp.error;
      setMayoristaDisponible(!mayoristaResp.error);
      setMayoristaError(mayoristaResp.error ? "El módulo Mayorista requiere su migración de base de datos y permisos; queda desactivado." : "");
      const estadosMayorista = new Map<string, boolean>(
        ((mayoristaResp.data ?? []) as Array<{ empresa_id: string; mayorista_habilitado: boolean }>).map((fila) => [String(fila.empresa_id), Boolean(fila.mayorista_habilitado)]),
      );

      if (accesosResp.error) throw accesosResp.error;
      type Acceso = Pick<EmpresaMatriz, "empresa_id" | "motivo" | "vence" | "vencida"> & { titular: string | null };
      const accesos = new Map((accesosResp.data as Acceso[]).map(a => [a.empresa_id, a]));
      const suspendidas = [...accesos.values()].filter(a => a.motivo).length;
      const filaResumen = Array.isArray(resumenResp.data) ? resumenResp.data[0] : resumenResp.data;
      setResumen({
        empresas_total: normalizarNumero(filaResumen?.empresas_total),
        empresas_activas: accesos.size - suspendidas,
        empresas_suspendidas: suspendidas,
        usuarios_activos: normalizarNumero(filaResumen?.usuarios_activos),
        clientes_portal: normalizarNumero(filaResumen?.clientes_portal),
      });
      setEmpresas(((empresasResp.data ?? []) as any[]).map((fila) => {
        const acceso = accesos.get(fila.empresa_id);
        if (!acceso) throw new Error("Acceso sin verificar");
        return {
          empresa_id: String(fila.empresa_id),
          nombre: String(fila.nombre ?? "Empresa"),
          razon_social: typeof fila.razon_social === "string" ? fila.razon_social : null,
          cuit: typeof fila.cuit === "string" ? fila.cuit : null,
          activa: !acceso.motivo,
          motivo: acceso.motivo || (acceso.titular && 'Titular: ' + acceso.titular),
          vence: acceso.vence,
          vencida: acceso.vencida,
          created_at: String(fila.created_at ?? ""),
          owner_email: typeof fila.owner_email === "string" ? fila.owner_email : null,
          owner_telefono: typeof fila.owner_telefono === "string" ? fila.owner_telefono : null,
          trial_started_at: String(fila.trial_started_at ?? fila.created_at ?? ""),
          usuarios_activos: normalizarNumero(fila.usuarios_activos),
          administradores: normalizarNumero(fila.administradores),
          vendedores: normalizarNumero(fila.vendedores),
          depositos: normalizarNumero(fila.depositos),
          clientes_portal: normalizarNumero(fila.clientes_portal),
          soporte_activo: Boolean(fila.soporte_activo),
          busqueda_ean_habilitada: Boolean(fila.busqueda_ean_habilitada),
          lector_celular_habilitado: Boolean(fila.lector_celular_habilitado),
          mayorista_habilitado: estadosMayorista.get(String(fila.empresa_id)) ?? false,
        };
      }));
    } catch (e) {
      console.error(e);
      setEmpresas([]);
      setMayoristaDisponible(false);
      setMayoristaError("No se pudo verificar la disponibilidad de Mayorista; el módulo queda desactivado.");
      setError("No pudimos cargar la Matriz. Revisá el despliegue de Supabase y volvé a intentar.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void cargar(); }, []);

  const filtradas = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return empresas.filter((empresa) => {
      const coincideTexto = !q || [empresa.nombre, empresa.razon_social, empresa.cuit, empresa.owner_email, empresa.owner_telefono].filter(Boolean).some((valor) => String(valor).toLowerCase().includes(q));
      const inicio = new Date(empresa.trial_started_at || empresa.created_at);
      const inicioIso = Number.isFinite(inicio.getTime()) ? inicio.toISOString().slice(0,10) : "";
      const venceIso = empresa.vence;
      return coincideTexto && (!fechaInicio || inicioIso === fechaInicio) && (!fechaVencimiento || venceIso === fechaVencimiento);
    });
  }, [empresas, busqueda, fechaInicio, fechaVencimiento]);

  const fechaCorta = (valor: Date) => Number.isFinite(valor.getTime()) ? valor.toLocaleDateString("es-AR") : "—";
  const telefonoWhatsApp = (valor: string | null) => {
    if (!valor) return "";
    let digitos = valor.replace(/\D/g, "");
    if (digitos.startsWith("0")) digitos = digitos.slice(1);
    if (!digitos.startsWith("54")) digitos = "54" + digitos;
    return digitos;
  };

  async function validarOperacionPropia() {
    if (readinessLoading) return;
    setReadinessLoading(true);
    setError("");
    setMensaje("");
    try {
      const resultado = await validarReadinessSigoAdministracion(
        empresas.map((empresa) => ({
          empresa_id: empresa.empresa_id,
          nombre: empresa.nombre,
          activa: empresa.activa,
        })),
      );
      setReadiness(resultado);
      setMensaje(
        resultado.ok
          ? "SIGO Administración superó la verificación en vivo de tenant, carga inicial, catálogo, stock e identidad para caja."
          : "La verificación en vivo terminó con puntos para revisar; no se certifica la carga todavía.",
      );
    } catch (e) {
      console.error(e);
      setReadiness(null);
      setError("No pudimos leer la evidencia operativa. La validación es de solo lectura y no modificó productos ni stock.");
    } finally {
      setReadinessLoading(false);
    }
  }

  async function copiarEvidenciaReadiness() {
    if (!readiness?.evidence) return;
    try {
      await navigator.clipboard.writeText(readiness.evidence);
      setMensaje("Evidencia operativa copiada.");
    } catch (e) {
      console.error(e);
      setError("No se pudo copiar automáticamente la evidencia; podés seleccionarla manualmente.");
    }
  }

  async function guardarFecha(empresa: EmpresaMatriz, fecha: string) {
    setWorkingId(empresa.empresa_id);
    setMensaje("");
    setError("");
    try {
      const { error } = await supabase.rpc("matriz_vencimiento_sigo", {
        p_empresa_id: empresa.empresa_id, p_fecha: fecha,
      });
      if (error) throw error;
      setMensaje(empresa.nombre + " · Vencimiento actualizado");
      await cargar();
    } catch {
      setError("No se pudo guardar el vencimiento. Actualizá la Matriz y verificá la fecha.");
    } finally {
      setWorkingId(null);
    }
  }

  async function cambiarEstado(empresa: EmpresaMatriz) {
    const proximo = !empresa.activa;
    const accion = proximo ? "reactivar" : "suspender";
    if (!window.confirm(`¿Querés ${accion} ${empresa.nombre}?`)) return;
    setWorkingId(empresa.empresa_id);
    setError("");
    setMensaje("");
    try {
      const { error: rpcError } = await supabase.rpc("matriz_actualizar_estado_empresa_sigo", {
        p_empresa_id: empresa.empresa_id,
        p_activa: proximo,
      });
      if (rpcError) throw rpcError;
      setMensaje(`${empresa.nombre}: estado actualizado correctamente.`);
      setReadiness(null);
      await cargar();
    } catch (e) {
      console.error(e);
      setError("No pudimos actualizar el estado de la empresa.");
    } finally {
      setWorkingId(null);
    }
  }

  async function cambiarBusquedaEan(empresa: EmpresaMatriz) {
    if (workingId) return;
    const proximo = !empresa.busqueda_ean_habilitada;
    setWorkingId(empresa.empresa_id);
    setError("");
    setMensaje("");
    try {
      const { error: rpcError } = await supabase.rpc("matriz_actualizar_modulo_empresa_sigo", {
        p_empresa_id: empresa.empresa_id,
        p_modulo_clave: "busqueda_ean",
        p_habilitado: proximo,
      });
      if (rpcError) throw rpcError;
      setEmpresas((actuales) => actuales.map((item) =>
        item.empresa_id === empresa.empresa_id
          ? { ...item, busqueda_ean_habilitada: proximo }
          : item
      ));
      setMensaje(`${empresa.nombre}: Buscar productos a través de EAN ${proximo ? "activado" : "desactivado"}.`);
    } catch (e) {
      console.error(e);
      setError("No pudimos actualizar el módulo de búsqueda de productos por EAN.");
    } finally {
      setWorkingId(null);
    }
  }

  async function cambiarLectorCelular(empresa: EmpresaMatriz) {
    if (workingId) return;
    const proximo = !empresa.lector_celular_habilitado;
    setWorkingId(empresa.empresa_id); setError(""); setMensaje("");
    try {
      const { error: rpcError } = await supabase.rpc("matriz_actualizar_modulo_empresa_sigo", {
        p_empresa_id: empresa.empresa_id,
        p_modulo_clave: "lector_celular_remoto",
        p_habilitado: proximo,
      });
      if (rpcError) throw rpcError;
      setEmpresas((actuales) => actuales.map((item) => item.empresa_id === empresa.empresa_id ? { ...item, lector_celular_habilitado: proximo } : item));
      setMensaje(`${empresa.nombre}: Lector celular remoto ${proximo ? "activado" : "desactivado"}.`);
    } catch (e) {
      console.error(e); setError("No pudimos actualizar el módulo Lector celular remoto.");
    } finally { setWorkingId(null); }
  }

  async function cambiarMayorista(empresa: EmpresaMatriz) {
    if (workingId || !mayoristaDisponible) return;
    const proximo = !empresa.mayorista_habilitado;
    setWorkingId(empresa.empresa_id);
    setError("");
    setMensaje("");
    try {
      const { error: rpcError } = await supabase.rpc("matriz_actualizar_modulo_empresa_sigo", {
        p_empresa_id: empresa.empresa_id,
        p_modulo_clave: "mayorista_distribuidora",
        p_habilitado: proximo,
      });
      if (rpcError) throw rpcError;
      setEmpresas((actuales) => actuales.map((item) =>
        item.empresa_id === empresa.empresa_id
          ? { ...item, mayorista_habilitado: proximo }
          : item
      ));
      setMensaje(`${empresa.nombre}: módulo Mayorista ${proximo ? "activado" : "desactivado"}.`);
    } catch (e) {
      console.error(e);
      setError("No pudimos actualizar Mayorista. Revisá que el catálogo del módulo esté migrado y disponible.");
    } finally {
      setWorkingId(null);
    }
  }

  async function abrirSoporte(empresa: EmpresaMatriz) {
    setWorkingId(empresa.empresa_id);
    setError("");
    setMensaje("");
    try {
      const { error: rpcError } = await supabase.rpc("matriz_iniciar_soporte_sigo", {
        p_empresa_id: empresa.empresa_id,
      });
      if (rpcError) throw rpcError;
      await onOpenEmpresa(empresa.empresa_id);
    } catch (e) {
      console.error(e);
      setError("No pudimos abrir el modo soporte para esa empresa.");
    } finally {
      setWorkingId(null);
    }
  }

  async function cerrarSoporte(empresa: EmpresaMatriz) {
    setWorkingId(empresa.empresa_id);
    setError("");
    setMensaje("");
    try {
      const { error: rpcError } = await supabase.rpc("matriz_finalizar_soporte_sigo", {
        p_empresa_id: empresa.empresa_id,
      });
      if (rpcError) throw rpcError;
      setMensaje(`Modo soporte cerrado para ${empresa.nombre}.`);
      await cargar();
    } catch (e) {
      console.error(e);
      setError("No pudimos cerrar el modo soporte.");
    } finally {
      setWorkingId(null);
    }
  }

  return (
    <main className="main sigo-matriz-main">
      <section className="content sigo-matriz-content">
        <div className="page-header sigo-matriz-header">
          <div>
            <span className="sigo-matriz-kicker">MATRIZ / SUPERADMIN</span>
            <h2>Administración central de SIGO</h2>
            <p>Empresas, usuarios y soporte desde un solo lugar, sin pedir contraseñas a clientes.</p>
          </div>
          <button className="admin-button" type="button" onClick={() => void cargar()} disabled={loading}>Actualizar</button>
        </div>

        <AdminNotifications />

        <div className="stats sigo-matriz-stats">
          <article className="stat-card"><span>Empresas</span><strong>{resumen.empresas_total}</strong><small>Total registradas</small></article>
          <article className="stat-card"><span>Activas</span><strong>{resumen.empresas_activas}</strong><small>Operativas</small></article>
          <article className="stat-card"><span>Usuarios</span><strong>{resumen.usuarios_activos}</strong><small>Miembros activos</small></article>
          <article className="stat-card"><span>Portal Cliente</span><strong>{resumen.clientes_portal}</strong><small>Usuarios cliente</small></article>
        </div>

        <section className="panel" aria-label="Verificación operativa de SIGO Administración">
          <div className="panel-header">
            <div>
              <h3>Preparación operativa · SIGO Administración</h3>
              <p>Control en vivo y de solo lectura: una empresa/caja, 983 Librería + 417 Computación, catálogo, costos, stock y códigos aptos para scanner.</p>
            </div>
            <button className="primary-button" type="button" onClick={() => void validarOperacionPropia()} disabled={loading || readinessLoading}>
              {readinessLoading ? "Validando…" : "Validar ahora"}
            </button>
          </div>

          {readiness ? (
            <div style={{ display: "grid", gap: 14 }}>
              <div className="stats sigo-matriz-stats">
                <article className="stat-card"><span>Estado</span><strong>{readiness.ok ? "APROBADO" : "REVISAR"}</strong><small>{readiness.empresasSigoAdministracion} SIGO Administración activa</small></article>
                <article className="stat-card"><span>Librería</span><strong>{readiness.libreriaVerified}/{readiness.libreriaSource}</strong><small>Objetivo 983/983 · {readiness.libreriaLotes}/10 lotes</small></article>
                <article className="stat-card"><span>Computación</span><strong>{readiness.computacionVerified}/{readiness.computacionSource}</strong><small>Objetivo 417/417 · {readiness.computacionLotes}/5 lotes</small></article>
                <article className="stat-card"><span>Total verificado</span><strong>{readiness.totalVerified}/{readiness.totalSource}</strong><small>{readiness.totalLotes}/15 lotes · duplicados {readiness.lotesDuplicados}</small></article>
                <article className="stat-card"><span>Catálogo</span><strong>{readiness.catalogoProductos}</strong><small>Leídos {readiness.catalogoLeido} · vendibles {readiness.vendiblesConStock}</small></article>
                <article className="stat-card"><span>Costos NULL</span><strong>{readiness.costosActualesNull}</strong><small>Debe ser 0</small></article>
                <article className="stat-card"><span>Stock NULL / negativo</span><strong>{readiness.stockNull} / {readiness.stockNegativo}</strong><small>Ambos deben ser 0</small></article>
                <article className="stat-card"><span>Códigos bloqueados</span><strong>{readiness.identidadesDuplicadas + readiness.legacyDupPendientes}</strong><small>{readiness.identidadesDuplicadas} duplicados · {readiness.legacyDupPendientes} LEGACY-DUP</small></article>
              </div>

              {readiness.productoPrueba ? (
                <div className="sigo-matriz-success">
                  <strong>Producto sugerido para prueba real:</strong> {readiness.productoPrueba.nombre} · código {readiness.productoPrueba.codigo} · stock {readiness.productoPrueba.stock} · precio ${readiness.productoPrueba.precio.toLocaleString("es-AR")}. Usalo para validar scanner → venta → caja → descuento exacto de stock.
                </div>
              ) : null}

              {readiness.bloqueosIdentidad.length > 0 ? (
                <div className="form-error" role="alert">
                  <strong>Identidades que requieren revisión física antes del scanner:</strong>
                  {readiness.bloqueosIdentidad.map((bloqueo) => <div key={bloqueo}>• {bloqueo}</div>)}
                </div>
              ) : null}

              {readiness.issues.length > 0 ? (
                <div className="form-error" role="alert">
                  {readiness.issues.map((issue) => <div key={issue}>• {issue}</div>)}
                </div>
              ) : null}

              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <code style={{ overflowWrap: "anywhere", fontSize: 12 }}>{readiness.evidence}</code>
                <button className="admin-button" type="button" onClick={() => void copiarEvidenciaReadiness()}>Copiar evidencia</button>
              </div>
            </div>
          ) : (
            <div className="empty-state">Todavía no se ejecutó la lectura en vivo. Este control no crea, edita ni elimina productos, stock o históricos.</div>
          )}
        </section>

        <section className="panel sigo-matriz-panel">
          <div className="panel-header sigo-matriz-tools">
            <div><h3>Empresas clientes</h3><p>{resumen.empresas_suspendidas} suspendida(s) · soporte auditable por empresa</p></div>
            <div className="sigo-matriz-filters">
              <input className="sigo-matriz-search" placeholder="Buscar empresa, CUIT o propietario" value={busqueda} onChange={(event) => setBusqueda(event.target.value)} />
              <label>Inicio <input type="date" value={fechaInicio} onChange={(event) => setFechaInicio(event.target.value)} /></label>
              <label>Vencimiento <input type="date" value={fechaVencimiento} onChange={(event) => setFechaVencimiento(event.target.value)} /></label>
              {(fechaInicio || fechaVencimiento) ? <button type="button" className="admin-button" onClick={() => { setFechaInicio(""); setFechaVencimiento(""); }}>Limpiar fechas</button> : null}
            </div>
          </div>

          {error ? <div className="form-error">{error}</div> : null}
          {mayoristaError ? <div className="empty-state" role="status">{mayoristaError}</div> : null}
          {mensaje ? <div className="sigo-matriz-success">{mensaje}</div> : null}

          {loading ? <div className="empty-state">Cargando Matriz…</div> : filtradas.length === 0 ? (
            <div className="empty-state">No hay empresas que coincidan con la búsqueda.</div>
          ) : (
            <div className="sigo-matriz-grid">
              {filtradas.map((empresa) => (
                <article className="sigo-matriz-company" key={empresa.empresa_id}>
                  <div className="sigo-matriz-company-head">
                    <div>
                      <div className="sigo-matriz-title-row">
                        <h4>{empresa.nombre}</h4>
                        <span className={empresa.activa ? "sigo-status active" : "sigo-status suspended"}>{empresa.activa ? (empresa.motivo ? "Titular bloqueado" : "Activa") : "Suspendida"}</span>
                        {empresa.motivo && <strong>{empresa.motivo}</strong>}
                        {empresa.soporte_activo ? <span className="sigo-status support">Soporte abierto</span> : null}
                      </div>
                      <p>{empresa.razon_social || empresa.owner_email || "Sin razón social informada"}</p>
                      <small>{empresa.cuit ? `CUIT ${empresa.cuit}` : "CUIT pendiente"}{empresa.owner_email ? ` · ${empresa.owner_email}` : ""}</small>
                    </div>
                  </div>

                  {(() => {
                    const inicio = new Date(empresa.trial_started_at || empresa.created_at);
                    const tel = telefonoWhatsApp(empresa.owner_telefono);
                    return <div className="sigo-matriz-commercial">
                      <span>Alta <strong>{fechaCorta(new Date(empresa.created_at))}</strong></span>
                      <span>Prueba <strong>{fechaCorta(inicio)}</strong></span>
                      <form onSubmit={event => {
                        event.preventDefault();
                        void guardarFecha(empresa, String(new FormData(event.currentTarget).get("fecha")));
                      }}>
                        <label>Vence <input type="date" name="fecha" required defaultValue={empresa.vence ?? ""} /></label>
                        <button type="submit" className="admin-button" disabled={workingId !== null}>Guardar fecha</button>
                      </form>
                      <strong className={empresa.vencida ? "trial-expired" : "trial-ok"}>
                        {empresa.vencida ? "Vencida · solo aviso" : empresa.vence ? "Vigente" : "Sin vencimiento"}
                      </strong>
                      {tel ? <a className="sigo-matriz-whatsapp" href={`https://wa.me/${tel}?text=${encodeURIComponent("Hola, te contacto desde SIGO Gestión por tu suscripción.")}`} target="_blank" rel="noreferrer" title={empresa.owner_telefono ?? "WhatsApp"} aria-label={`WhatsApp de ${empresa.nombre}`}><img src="/whatsapp.svg" alt="" /></a> : <span className="sigo-no-phone">Sin teléfono</span>}
                    </div>;
                  })()}
                  <div className="sigo-matriz-metrics">
                    <span><strong>{empresa.usuarios_activos}</strong> usuarios</span>
                    <span><strong>{empresa.administradores}</strong> admin</span>
                    <span><strong>{empresa.vendedores}</strong> vendedores</span>
                    <span><strong>{empresa.depositos}</strong> depósito</span>
                    <span><strong>{empresa.clientes_portal}</strong> clientes</span>
                  </div>

                  <div className="sigo-matriz-actions">
                    <button className={empresa.busqueda_ean_habilitada ? "admin-button" : "primary-button"} type="button" disabled={workingId === empresa.empresa_id} onClick={() => void cambiarBusquedaEan(empresa)}>
                      {empresa.busqueda_ean_habilitada ? "EAN: Activo" : "Agregar módulo EAN"}
                    </button>
                    <button className={empresa.lector_celular_habilitado ? "admin-button" : "primary-button"} type="button" disabled={workingId === empresa.empresa_id} onClick={() => void cambiarLectorCelular(empresa)}>
                      {empresa.lector_celular_habilitado ? "📱 Lector celular: Activo" : "📱 Agregar lector celular"}
                    </button>
                    <button className={empresa.mayorista_habilitado ? "admin-button" : "primary-button"} type="button" disabled={!mayoristaDisponible || workingId === empresa.empresa_id} onClick={() => void cambiarMayorista(empresa)} aria-label={empresa.mayorista_habilitado ? "Desactivar módulo Mayorista" : "Agregar módulo Mayorista"}>
                      {empresa.mayorista_habilitado ? "Mayorista: Activo" : "Agregar módulo Mayorista"}
                    </button>
                    {empresa.soporte_activo ? (
                      <button className="admin-button" type="button" disabled={workingId === empresa.empresa_id} onClick={() => void cerrarSoporte(empresa)}>Cerrar soporte</button>
                    ) : (
                      <button className="primary-button" type="button" disabled={!empresa.activa || workingId === empresa.empresa_id} onClick={() => void abrirSoporte(empresa)}>Entrar en soporte</button>
                    )}
                    <button className={empresa.activa ? "admin-button danger-button" : "admin-button"} type="button" disabled={workingId === empresa.empresa_id} onClick={() => void cambiarEstado(empresa)}>
                      {empresa.activa ? "Suspender" : "Reactivar"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </section>
    </main>
  );
}
