/**
 * Cena de Fin de Año del Hockey · Regatas Andino
 * Recibe el formulario de la invitación, guarda el comprobante en Google Drive
 * y agrega una fila en la planilla.
 *
 * ─────────────────────────────── CÓMO INSTALARLO ───────────────────────────────
 * 1. Crear una planilla nueva en Google Sheets (con la cuenta del club o de quien
 *    organiza). Por ejemplo: "Cena Hockey 2026 – Inscriptos".
 * 2. En la planilla: Extensiones → Apps Script.
 * 3. Borrar lo que haya en el editor, pegar TODO este archivo y guardar (💾).
 * 4. Arriba a la derecha: Implementar → Nueva implementación.
 *      - Tipo (ícono ⚙️): Aplicación web
 *      - Ejecutar como: Yo
 *      - Quién tiene acceso: Cualquier usuario
 *    → Implementar → Autorizar acceso (elegir la cuenta, "Configuración avanzada" →
 *      "Ir a … (no seguro)" → Permitir). Es normal: el script es tuyo.
 * 5. Copiar la "URL de la aplicación web" (termina en /exec) y pegarla en
 *    js/main.js → CONFIG.sheetsUrl.
 *
 * Los comprobantes quedan en una carpeta de tu Google Drive llamada
 * "Comprobantes Cena Hockey" y son PRIVADOS: solo los ve quien tenga acceso a
 * esa carpeta. Para que otra persona de la organización los vea, compartí la
 * planilla y la carpeta con ella.
 *
 * Si más adelante cambiás este código: Implementar → Gestionar implementaciones →
 * ✏️ → Versión: "Nueva versión" → Implementar (así la URL sigue siendo la misma).
 * ────────────────────────────────────────────────────────────────────────────────
 */

const HOJA = 'Inscriptos';
const CARPETA = 'Comprobantes Cena Hockey';
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB por comprobante

// Tienen que coincidir con las categorías de CONFIG.precios en js/main.js
// Si se agrega una categoría, la columna se crea sola en la planilla (al lado de las otras).
const CATEGORIAS = ['7ma', '8va', '9na', '10ma', '6ta', '5ta', 'PS', 'Baile'];

// Una columna por categoría con la cantidad de entradas, así se pueden sumar fácil.
const COLUMNAS = [
  'Fecha', 'Nombre y apellido', 'Teléfono', 'Pago',
  ...CATEGORIAS,
  'Total entradas', 'Monto', 'Titular de la cuenta', 'Comprobante', 'Miniatura',
  'Quiénes van', 'Comentarios', 'Pago verificado', 'Ingresaron', 'Chequeo comprobante',
];
// Posición en una planilla nueva (la real puede tener las columnas en otro orden:
// para escribir se busca cada columna por su encabezado, ver columnasDe)
const col = (nombre) => COLUMNAS.indexOf(nombre) + 1;
const COL_MONTO = col('Monto');
const ALTO_FILA_CON_MINIATURA = 110; // píxeles

function doPost(e) {
  let d;
  try {
    d = JSON.parse(e.postData.contents);
  } catch (err) {
    return responder({ ok: false, error: 'Datos inválidos' });
  }

  // Página de ingreso → Pagos: leer un comprobante tarda unos segundos, así que no se
  // toma el bloqueo general (el formulario sigue funcionando mientras tanto).
  if (d.accion === 'verificar') {
    try {
      return verificarPagos(d);
    } catch (err) {
      return responder({ ok: false, error: String(err) });
    }
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // Página de ingreso (/puerta): marcar quién entró
    if (d.accion === 'ingreso') return marcarIngreso(d);

    // Trampa para bots: el campo "website" está oculto en el formulario.
    if (d.website) return responder({ ok: true });

    const obligatorios = ['nombre', 'titular'];
    for (const campo of obligatorios) {
      if (!d[campo] || String(d[campo]).trim() === '') {
        return responder({ ok: false, error: 'Falta el campo: ' + campo });
      }
    }

    // Entradas por categoría (números enteros entre 0 y 20)
    const entradas = CATEGORIAS.map((c) => {
      const n = Math.floor(Number(d.entradas && d.entradas[c]) || 0);
      return Math.min(20, Math.max(0, n));
    });
    const totalEntradas = entradas.reduce((a, b) => a + b, 0);
    if (totalEntradas === 0) return responder({ ok: false, error: 'No se eligió ninguna entrada' });

    const hoja = obtenerHoja();

    // Guardar comprobante en Drive
    let link = '';
    if (d.archivo && d.archivo.base64) {
      const bytes = Utilities.base64Decode(d.archivo.base64);
      if (bytes.length > MAX_BYTES) return responder({ ok: false, error: 'El archivo es demasiado grande' });
      const tipo = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(d.archivo.tipo)
        ? d.archivo.tipo : 'application/octet-stream';
      const fecha = Utilities.formatDate(new Date(), 'America/Argentina/Mendoza', 'yyyy-MM-dd HH.mm');
      const cats = CATEGORIAS.filter((c, i) => entradas[i] > 0).join(' ');
      const nombreArchivo = fecha + ' - ' + limpiar(d.nombre) + ' - ' + cats + ' - ' + limpiar(d.pago || 'Total') + extension(tipo, d.archivo.nombre);
      const archivo = obtenerCarpeta().createFile(Utilities.newBlob(bytes, tipo, nombreArchivo));
      link = archivo.getUrl();
    }

    const pago = ['Total', '1ª cuota', '2ª cuota'].indexOf(d.pago) >= 0 ? d.pago : 'Total';

    // La 2ª cuota paga entradas que ya se contaron con la 1ª: no se vuelven a sumar
    // en las columnas de categorías ni en "Total entradas". Quedan anotadas en
    // Comentarios para poder controlarlas contra la fila de la 1ª cuota.
    const esSegunda = pago === '2ª cuota';
    let comentarios = d.comentarios || '';
    if (esSegunda) {
      const detalle = CATEGORIAS.filter((c, i) => entradas[i] > 0).map((c) => c + ' ×' + entradas[CATEGORIAS.indexOf(c)]).join(' · ');
      comentarios = '[2ª cuota de: ' + detalle + ']' + (comentarios ? ' ' + comentarios : '');
    }

    // Cada dato va a la columna con ese encabezado, esté donde esté en la planilla
    const valores = {
      'Fecha': new Date(),
      'Nombre y apellido': seguro(d.nombre),
      'Teléfono': seguro(d.telefono || ''),
      'Pago': pago,
      'Total entradas': esSegunda ? '' : totalEntradas,
      'Monto': Number(d.monto) || '',
      'Titular de la cuenta': seguro(d.titular),
      'Quiénes van': seguro(d.asistentes || ''),
      'Comentarios': seguro(comentarios),
      'Pago verificado': false,
    };
    CATEGORIAS.forEach((c, i) => { valores[c] = esSegunda ? '' : entradas[i] || ''; });
    const cols = columnasDe(hoja);
    const filaNueva = new Array(hoja.getLastColumn()).fill('');
    Object.keys(valores).forEach((nombre) => {
      const c = cols[nombre] || asegurarColumna(hoja, nombre);
      while (filaNueva.length < c) filaNueva.push('');
      filaNueva[c - 1] = valores[nombre];
    });
    hoja.appendRow(filaNueva);

    const fila = hoja.getLastRow();
    const COL_COMPROBANTE = cols['Comprobante'] || asegurarColumna(hoja, 'Comprobante');
    const COL_MINIATURA = cols['Miniatura'] || asegurarColumna(hoja, 'Miniatura');
    const COL_VERIFICADO = cols['Pago verificado'] || asegurarColumna(hoja, 'Pago verificado');
    if (link) {
      hoja.getRange(fila, COL_COMPROBANTE).setRichTextValue(
        SpreadsheetApp.newRichTextValue().setText('Ver comprobante').setLinkUrl(link).build()
      );
    } else {
      hoja.getRange(fila, COL_COMPROBANTE).setValue('Sin comprobante');
    }
    hoja.getRange(fila, COL_VERIFICADO).insertCheckboxes();

    // Miniatura dentro de la celda (solo fotos/capturas; los PDF quedan con el link)
    const mini = d.archivo && d.archivo.miniatura;
    if (mini && /^[A-Za-z0-9+/=]+$/.test(mini) && mini.length < 400000) {
      try {
        const imagen = SpreadsheetApp.newCellImage()
          .setSourceUrl('data:image/jpeg;base64,' + mini)
          .setAltTextTitle('Comprobante de ' + limpiar(d.nombre))
          .build();
        hoja.getRange(fila, COL_MINIATURA).setValue(imagen);
        hoja.setRowHeight(fila, ALTO_FILA_CON_MINIATURA);
      } catch (err) {
        hoja.getRange(fila, COL_MINIATURA).setValue('(sin vista previa)');
      }
    } else {
      hoja.getRange(fila, COL_MINIATURA).setValue(link ? '(ver link)' : '');
    }

    return responder({ ok: true });
  } catch (err) {
    return responder({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Para probar que la implementación responde: abrir la URL /exec en el navegador.
// Con ?accion=puerta&clave=… devuelve la lista para la página de ingreso.
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.accion === 'puerta') {
    if (!claveOk(p.clave)) return responder({ ok: false, error: 'clave' });
    const lista = armarGrupos(leerFilas(obtenerHoja()));
    return responder({ ok: true, actualizado: new Date().toISOString(), grupos: lista.grupos, totales: lista.totales });
  }
  return responder({ ok: true, mensaje: 'El formulario de la Cena del Hockey está funcionando.' });
}

function obtenerHoja() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let hoja = ss.getSheetByName(HOJA);
  if (!hoja) hoja = ss.insertSheet(HOJA);
  if (hoja.getLastRow() === 0) {
    hoja.appendRow(COLUMNAS);
    hoja.getRange(1, 1, 1, COLUMNAS.length).setFontWeight('bold').setBackground('#0a1a6e').setFontColor('#ffffff');
    hoja.setFrozenRows(1);
    hoja.getRange('A:A').setNumberFormat('dd/MM/yyyy HH:mm');
    hoja.getRange(1, COL_MONTO, hoja.getMaxRows(), 1).setNumberFormat('$ #,##0');
    hoja.setColumnWidths(col(CATEGORIAS[0]), CATEGORIAS.length, 48);
    hoja.getRange(1, col(CATEGORIAS[0]), hoja.getMaxRows(), CATEGORIAS.length + 1).setHorizontalAlignment('center');
    hoja.setColumnWidth(COL_MINIATURA, 130);
    hoja.getRange(1, 1, 1000, COLUMNAS.length).setVerticalAlignment('middle');
  }
  // Categorías nuevas (por ej. "Baile") en una planilla que ya existía
  CATEGORIAS.forEach((c) => asegurarColumna(hoja, c));
  return hoja;
}

// { encabezado: número de columna } según la fila 1 de la planilla
function columnasDe(hoja) {
  const enc = hoja.getRange(1, 1, 1, Math.max(1, hoja.getLastColumn())).getValues()[0].map(String);
  const cols = {};
  enc.forEach((n, i) => { if (n && !cols[n]) cols[n] = i + 1; });
  return cols;
}

function obtenerCarpeta() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('CARPETA_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* se borró: crear otra */ }
  }
  const carpeta = DriveApp.createFolder(CARPETA);
  props.setProperty('CARPETA_ID', carpeta.getId());
  return carpeta;
}

// Evita que un texto que empieza con =, +, - o @ se interprete como fórmula.
function seguro(v) {
  const s = String(v).slice(0, 300).trim();
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function limpiar(v) {
  return String(v).replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 60) || 'sin-nombre';
}

function extension(tipo, nombreOriginal) {
  const m = String(nombreOriginal || '').match(/\.[a-z0-9]{2,5}$/i);
  if (m) return m[0].toLowerCase();
  return { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' }[tipo] || '';
}

function responder(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ═══════════════════════════ PÁGINA DE INGRESO (/puerta) ═══════════════════════════
 * La página puerta/ del sitio busca a la gente cuando llega y marca cuántos entraron.
 * Para usarla:
 * 1. Cargar la clave: ⚙️ Configuración del proyecto → Propiedades de la secuencia de
 *    comandos → propiedad CLAVE_PUERTA con la clave que quieras. (O elegir la función
 *    "crearClavePuerta" arriba y tocar Ejecutar: inventa una y la muestra en el registro.)
 *    El link para la puerta es URL_PUERTA + "#clave=" + la clave.
 * 2. Implementar → Gestionar implementaciones → ✏️ → Versión: "Nueva versión" → Implementar.
 * Los ingresos se guardan en la columna "Ingresaron" de la hoja Inscriptos.
 * ═══════════════════════════════════════════════════════════════════════════════════ */

// Tienen que coincidir con CONFIG.precios en js/main.js
const PRECIOS = { '7ma': 35000, '8va': 35000, '9na': 35000, '10ma': 35000, '6ta': 35000, '5ta': 70000, 'PS': 70000, 'Baile': 30000 };
const URL_PUERTA = 'https://ivancsir.github.io/cena-hockey/puerta/';

function crearClavePuerta() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  let clave = '';
  for (let i = 0; i < 10; i++) clave += abc[Math.floor(Math.random() * abc.length)];
  PropertiesService.getScriptProperties().setProperty('CLAVE_PUERTA', clave);
  Logger.log('Clave de la puerta: ' + clave);
  Logger.log('Link para la puerta (ya trae la clave): ' + URL_PUERTA + '#clave=' + clave);
}

function claveOk(clave) {
  const real = PropertiesService.getScriptProperties().getProperty('CLAVE_PUERTA');
  return !!real && String(clave || '') === real;
}

// Columnas agregadas después ("Ingresaron", "Chequeo comprobante"): si la planilla es
// anterior, se agregan al final. Una categoría nueva va justo antes de "Total entradas".
function asegurarColumna(hoja, nombre) {
  const enc = hoja.getRange(1, 1, 1, Math.max(1, hoja.getLastColumn())).getValues()[0].map(String);
  const i = enc.indexOf(nombre);
  if (i >= 0) return i + 1;
  const iTotal = enc.indexOf('Total entradas');
  const esCategoria = CATEGORIAS.indexOf(nombre) >= 0;
  let c = hoja.getLastColumn() + 1;
  if (esCategoria && iTotal >= 0) {
    c = iTotal + 1;
    hoja.insertColumnBefore(c);
  }
  hoja.getRange(1, c).setValue(nombre).setFontWeight('bold').setBackground('#0a1a6e').setFontColor('#ffffff');
  if (esCategoria) {
    hoja.setColumnWidth(c, 48);
    hoja.getRange(1, c, hoja.getMaxRows(), 1).setHorizontalAlignment('center');
  } else if (nombre === 'Ingresaron') hoja.getRange(1, c, hoja.getMaxRows(), 1).setHorizontalAlignment('center');
  else hoja.setColumnWidth(c, 300);
  return c;
}

function columnaIngresaron(hoja) {
  return asegurarColumna(hoja, 'Ingresaron');
}

function leerFilas(hoja) {
  if (hoja.getLastRow() < 2) return [];
  columnaIngresaron(hoja);
  asegurarColumna(hoja, 'Chequeo comprobante');
  const valores = hoja.getDataRange().getValues();
  const enc = valores[0].map(String);
  const v = (fila, nombre) => { const i = enc.indexOf(nombre); return i >= 0 ? fila[i] : ''; };
  // El link al comprobante está como hipervínculo en el texto "Ver comprobante"
  const iComp = enc.indexOf('Comprobante');
  const links = iComp >= 0
    ? hoja.getRange(2, iComp + 1, valores.length - 1, 1).getRichTextValues().map((x) => (x[0] && x[0].getLinkUrl()) || '')
    : [];
  return valores.slice(1).map((r, k) => {
    const entradas = {};
    CATEGORIAS.forEach((c) => { const n = Number(v(r, c)) || 0; if (n > 0) entradas[c] = n; });
    return {
      fila: k + 2,
      nombre: String(v(r, 'Nombre y apellido')).replace(/^'/, '').trim(),
      telefono: String(v(r, 'Teléfono')).replace(/^'/, ''),
      pago: String(v(r, 'Pago')) || 'Total',
      entradas: entradas,
      monto: Number(v(r, 'Monto')) || 0,
      quienes: String(v(r, 'Quiénes van')).replace(/^'/, '').trim(),
      comentarios: String(v(r, 'Comentarios')),
      verificado: v(r, 'Pago verificado') === true,
      ingresaron: Number(v(r, 'Ingresaron')) || 0,
      chequeo: String(v(r, 'Chequeo comprobante')),
      link: links[k] || '',
    };
  }).filter((f) => f.nombre);
}

/**
 * Junta cada 1ª cuota con su 2ª cuota y calcula cuánto falta pagar.
 * Una 2ª cuota se une a una 1ª cuota con las mismas entradas y:
 *   1) el mismo teléfono (últimos 7 dígitos), o si no
 *   2) el mismo nombre: todas las palabras del nombre más corto están en el más largo
 *      ("Juan Perez" = "Juan Pérez García"), con al menos 2 palabras.
 * Si no hay un único candidato, no adivina: queda "revisar".
 */
function armarGrupos(filas) {
  const grupos = [];
  const segundas = [];
  filas.forEach((f) => {
    if (f.pago === '2ª cuota') {
      // Desde que la 2ª cuota no suma entradas, el detalle queda en Comentarios
      const m = f.comentarios.match(/\[2ª cuota de: ([^\]]*)\]/);
      if (m) {
        f.entradas = {};
        m[1].split('·').forEach((p) => {
          const x = p.trim().match(/^(\S+)\s*×\s*(\d+)$/);
          if (x) f.entradas[x[1]] = Number(x[2]);
        });
      }
      segundas.push(f);
    } else if (totalDe(f.entradas) > 0) {
      grupos.push({ f: f, cuotas: [], posibles: [], repetida: [] });
    }
  });

  const sueltas = [];
  segundas.forEach((s) => {
    const cats = claveEntradas(s.entradas);
    const cands = grupos.filter((g) => g.f.pago === '1ª cuota' && claveEntradas(g.f.entradas) === cats);
    const t = tel7(s.telefono);
    const porTel = t ? cands.filter((g) => tel7(g.f.telefono) === t) : [];
    let elegido = porTel.length === 1 ? porTel[0] : null;
    let dudosos = porTel;
    if (!elegido) {
      let porNombre = (porTel.length > 1 ? porTel : cands).filter((g) => mismoNombre(g.f.nombre, s.nombre));
      if (porNombre.length > 1) {
        // Si uno está escrito exactamente igual, es ese
        const iguales = porNombre.filter((g) => igualNombre(g.f.nombre, s.nombre));
        if (iguales.length === 1) porNombre = iguales;
      }
      if (porNombre.length > 1) {
        const libres = porNombre.filter((g) => g.cuotas.length === 0);
        if (libres.length === 1) porNombre = libres;
      }
      if (porNombre.length === 1) elegido = porNombre[0];
      else if (porNombre.length > 1) dudosos = porNombre;
    }
    if (elegido) elegido.cuotas.push(s);
    else {
      sueltas.push({ s: s, dudosos: dudosos });
      dudosos.forEach((g) => g.posibles.push(s.fila));
    }
  });

  // Compras repetidas (por ejemplo, alguien que mandó el formulario dos veces)
  grupos.forEach((a, i) => grupos.slice(i + 1).forEach((b) => {
    if (a.f.pago !== b.f.pago || claveEntradas(a.f.entradas) !== claveEntradas(b.f.entradas)) return;
    const ta = tel7(a.f.telefono);
    if ((ta && ta === tel7(b.f.telefono)) || igualNombre(a.f.nombre, b.f.nombre)) {
      a.repetida.push(b.f.fila);
      b.repetida.push(a.f.fila);
    }
  }));

  const salida = grupos.map((g) => {
    const f = g.f;
    const total = totalDe(f.entradas);
    const esperado = esperadoDe(f.entradas);
    const todas = [f].concat(g.cuotas);
    const pagado = todas.reduce((a, r) => a + (r.monto || montoEsperado(r.pago, esperado)), 0);
    const falta = Math.max(0, esperado - pagado);
    let estado = falta > 0 ? 'falta' : todas.every((r) => r.verificado) ? 'ok' : 'sinverificar';
    const notas = [];
    if (falta > 0 && g.posibles.length) {
      estado = 'revisar';
      notas.push('Puede que su 2ª cuota sea la fila ' + g.posibles.join(', ') + ' de Inscriptos.');
    }
    if (g.repetida.length) notas.push('¿Compra repetida? Mirá también la fila ' + g.repetida.join(', ') + '.');
    return {
      id: f.fila,
      nombre: f.nombre,
      quienes: f.quienes,
      tel: ultimos4(f.telefono),
      telefono: f.telefono, // completo, para el recordatorio por WhatsApp de la 2ª cuota
      entradas: f.entradas,
      total: total,
      ingresaron: Math.min(f.ingresaron, total),
      estado: estado,
      falta: falta,
      filas: todas.map((r) => r.fila),
      esperado: esperado,
      cuotas: todas.map((r) => resumenCuota(r, esperado)),
      nota: notas.join(' '),
      comentarios: comentariosDe(todas),
    };
  });

  sueltas.forEach((x) => {
    const s = x.s;
    salida.push({
      id: 's' + s.fila,
      suelta: true,
      nombre: s.nombre,
      quienes: s.quienes,
      tel: ultimos4(s.telefono),
      entradas: s.entradas,
      total: 0,
      ingresaron: 0,
      estado: 'revisar',
      falta: 0,
      filas: [s.fila],
      esperado: 0,
      cuotas: [resumenCuota(s, esperadoDe(s.entradas))],
      comentarios: comentariosDe([s]),
      nota: '2ª cuota sin unir a su 1ª cuota' +
        (x.dudosos.length ? ' (¿fila ' + x.dudosos.map((g) => g.f.fila).join(' o ') + '?)' : '') +
        '. Corregí el teléfono o el nombre en Inscriptos para que coincidan con la 1ª cuota.',
    });
  });

  const totales = salida.reduce((a, g) => ({ entradas: a.entradas + g.total, ingresaron: a.ingresaron + g.ingresaron }), { entradas: 0, ingresaron: 0 });
  return { grupos: salida, totales: totales };
}

function marcarIngreso(d) {
  if (!claveOk(d.clave)) return responder({ ok: false, error: 'clave' });
  const hoja = obtenerHoja();
  const col = columnaIngresaron(hoja);
  const fila = leerFilas(hoja).filter((f) => f.fila === Number(d.fila) && f.pago !== '2ª cuota')[0];
  if (!fila) return responder({ ok: false, error: 'cambio' });
  // Si alguien ordenó o borró filas, ese número ya es de otra persona: no se toca nada
  if (d.nombre && palabras(d.nombre).join(' ') !== palabras(fila.nombre).join(' ')) {
    return responder({ ok: false, error: 'cambio' });
  }

  // Cada toque tiene un id: si el celular reintenta por mala señal, no se cuenta dos veces
  const cache = CacheService.getScriptCache();
  const op = 'op_' + String(d.op || '').slice(0, 60);
  let actual = fila.ingresaron;
  if (!d.op || !cache.get(op)) {
    const delta = Math.max(-20, Math.min(20, Math.round(Number(d.delta) || 0)));
    actual = Math.max(0, Math.min(totalDe(fila.entradas), actual + delta));
    hoja.getRange(fila.fila, col).setValue(actual || '');
    if (d.op) cache.put(op, '1', 21600);
  }
  return responder({ ok: true, id: fila.fila, ingresaron: actual });
}

// Comentarios que dejó la gente en el formulario (celíacos, vegetarianos…), sin la marca
// interna "[2ª cuota de: …]" y sin repetir si los escribió en las dos cuotas
function comentariosDe(filas) {
  const vistos = [];
  filas.forEach((r) => {
    const t = String(r.comentarios || '').replace(/\[2ª cuota de: [^\]]*\]/g, '').replace(/^'/, '').trim();
    if (t && vistos.indexOf(t) < 0) vistos.push(t);
  });
  return vistos.join(' · ');
}

function esperadoDe(entradas) {
  return Object.keys(entradas).reduce((a, c) => a + (PRECIOS[c] || 0) * entradas[c], 0);
}

// Cuánto tendría que decir el comprobante de esa fila (cada cuota es la mitad)
function montoEsperado(pago, esperado) {
  return pago === 'Total' ? esperado : esperado / 2;
}

function resumenCuota(r, esperado) {
  return {
    fila: r.fila,
    nombre: r.nombre, // para comprobar que la fila no se corrió antes de escribir en ella
    pago: r.pago,
    monto: montoEsperado(r.pago, esperado),
    verificado: r.verificado,
    chequeo: r.chequeo || '',
    link: r.link || '',
  };
}

/* ═════════════════════ VERIFICAR PAGOS (apartado "Pagos" de /puerta) ═════════════════════
 * Lee el texto de cada comprobante sin verificar con el reconocimiento de texto de Google
 * Drive (gratis, no sale de tu Drive) y busca el monto que corresponde y el CVU de la cuenta
 * que recibe la plata. Si encuentra las dos cosas, tilda "Pago verificado". Lo que vio queda en
 * "Chequeo comprobante". Además no acepta un comprobante que ya se usó en otra cuota o compra
 * (ver "Comprobantes repetidos").
 * Hace falta activar una vez el servicio "Drive API": en el editor, Servicios (+) → Drive API → Agregar.
 * ═════════════════════════════════════════════════════════════════════════════════════════ */

// CVU de la cuenta de Mercado Pago del alias de CONFIG.pago en js/main.js. Si el comprobante no
// lo muestra, se acepta el nombre (ver evaluarTexto).
const CVU_DESTINO = '0000003100073861727124';

function verificarPagos(d) {
  if (!claveOk(d.clave)) return responder({ ok: false, error: 'clave' });
  const hoja = obtenerHoja();
  const grupo = buscarGrupo(hoja, d);
  if (!grupo) return responder({ ok: false, error: 'cambio' });
  if (!d.aMano && typeof Drive === 'undefined') {
    return responder({ ok: false, error: 'Falta activar el servicio "Drive API" en el Apps Script' });
  }

  const colVerif = asegurarColumna(hoja, 'Pago verificado');
  const colChequeo = asegurarColumna(hoja, 'Chequeo comprobante');
  const colDatos = asegurarColumna(hoja, 'Datos comprobante');
  const colNombre = asegurarColumna(hoja, 'Nombre y apellido');
  const colPago = asegurarColumna(hoja, 'Pago');

  // Lo que ya se leyó de cada comprobante (archivo, n° de operación, fecha), para no aceptar
  // en la 2ª cuota el mismo comprobante de la 1ª, ni el de otra compra.
  const leidos = {};
  if (!d.aMano) {
    const iDatos = colDatos - 1;
    const valores = hoja.getDataRange().getValues();
    valores.slice(1).forEach((fila, k) => {
      const x = leerDatosGuardados(fila[iDatos]);
      if (x) leidos[k + 2] = x;
    });
  }

  // Leer el comprobante tarda unos segundos: si mientras tanto alguien borró u ordenó filas,
  // ese número ya puede ser de otra persona. Se comprueba justo antes de escribir.
  let filasCorridas = false;
  const escribir = (c, valores) => {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      const nombre = String(hoja.getRange(c.fila, colNombre).getValue()).replace(/^'/, '');
      const pago = String(hoja.getRange(c.fila, colPago).getValue()) || 'Total';
      if (palabras(nombre).join(' ') !== palabras(c.nombre).join(' ') || pago !== c.pago) {
        filasCorridas = true;
        return;
      }
      Object.keys(valores).forEach((col) => hoja.getRange(c.fila, Number(col)).setValue(valores[col]));
    } finally {
      lock.releaseLock();
    }
  };

  grupo.cuotas.filter((c) => !c.verificado).forEach((c) => {
    if (filasCorridas) return;
    if (d.aMano) {
      const texto = '✅ Verificado a mano · ' + Utilities.formatDate(new Date(), 'America/Argentina/Mendoza', 'dd/MM HH:mm');
      escribir(c, { [colChequeo]: texto, [colVerif]: true });
      return;
    }
    const r = revisarComprobante(c.link, c.monto);
    if (r.datos) {
      // Las otras cuotas de esta compra que se verificaron antes de guardar estos datos: se leen ahora
      grupo.cuotas.forEach((o) => {
        if (o.fila === c.fila || !o.verificado || leidos[o.fila] || !o.link || filasCorridas) return;
        const x = revisarComprobante(o.link, o.monto).datos;
        if (!x) return;
        leidos[o.fila] = x;
        escribir(o, { [colDatos]: JSON.stringify(x) });
      });
      const repetido = buscarRepetido(r.datos, c.fila, grupo.cuotas.map((o) => o.fila), leidos);
      if (repetido) {
        r.ok = false;
        r.texto = '⚠️ Parece el mismo comprobante que la fila ' + repetido.fila + ' (' + repetido.motivo + ')';
      }
      leidos[c.fila] = r.datos;
    }
    const valores = { [colChequeo]: r.texto };
    if (r.datos) valores[colDatos] = JSON.stringify(r.datos);
    if (r.ok) valores[colVerif] = true;
    escribir(c, valores);
  });

  if (filasCorridas) return responder({ ok: false, error: 'cambio' });
  return responder({ ok: true, grupo: buscarGrupo(hoja, d) });
}

// La compra (fila de la 1ª cuota o del total) con sus cuotas; null si esa fila ya es de otra persona
function buscarGrupo(hoja, d) {
  const grupo = armarGrupos(leerFilas(hoja)).grupos.filter((g) => g.id === Number(d.fila))[0];
  if (!grupo) return null;
  if (d.nombre && palabras(d.nombre).join(' ') !== palabras(grupo.nombre).join(' ')) return null;
  return grupo;
}

function revisarComprobante(link, esperado) {
  const id = (String(link).match(/\/d\/([\w-]+)/) || String(link).match(/[?&]id=([\w-]+)/) || [])[1];
  if (!id) return { ok: false, texto: '⚠️ No hay comprobante' };
  let blob;
  try {
    blob = DriveApp.getFileById(id).getBlob();
  } catch (e) {
    return { ok: false, texto: '⚠️ No se pudo abrir el comprobante (' + String(e.message || e).slice(0, 80) + ')' };
  }

  const md5 = huellaArchivo(blob);
  let texto;
  try {
    texto = textoDelArchivo(blob);
  } catch (e) {
    return { ok: false, texto: '⚠️ No se pudo leer el comprobante (' + String(e.message || e).slice(0, 80) + ')', datos: { md5: md5 } };
  }
  const r = evaluarTexto(texto, esperado);
  r.datos = Object.assign({ md5: md5 }, datosDelTexto(texto));
  return r;
}

/* ─────────────── Comprobantes repetidos ───────────────
 * Cada comprobante leído deja en "Datos comprobante" una huella del archivo, el n° de operación,
 * la fecha y la hora. Así no pasa la 2ª cuota con el mismo comprobante de la 1ª (ni con el de
 * otra persona). Contra toda la planilla se compara el archivo y el n° de operación; dentro de la
 * misma compra también la fecha: dos cuotas pagadas el mismo día y a la misma hora son raras. */

function huellaArchivo(blob) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, blob.getBytes())
    .map((b) => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join('');
}

function leerDatosGuardados(v) {
  if (!v) return null;
  try {
    const x = JSON.parse(String(v));
    return x && typeof x === 'object' ? x : null;
  } catch (e) {
    return null;
  }
}

// "19/11/26", "19-11-2026", "2026-11-19" → "19/11/2026"; '' si no se entiende
function normalizarFecha(s) {
  const t = String(s || '');
  let m = t.match(/(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})/);
  if (m) return ('0' + m[3]).slice(-2) + '/' + ('0' + m[2]).slice(-2) + '/' + m[1];
  m = t.match(/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/);
  if (!m) return '';
  const anio = m[3].length === 2 ? '20' + m[3] : m[3];
  return ('0' + m[1]).slice(-2) + '/' + ('0' + m[2]).slice(-2) + '/' + anio;
}

// "9:05", "09:05:33", "21.05 hs" → "09:05" / "21:05"; '' si no se entiende
function normalizarHora(s) {
  const m = String(s || '').match(/(\d{1,2})[:.](\d{2})/);
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : '';
}

// Por qué dos comprobantes parecen el mismo ('' si no). mismaCompra: si son cuotas de la misma compra.
function mismoComprobante(a, b, mismaCompra) {
  if (a.md5 && a.md5 === b.md5) return 'es el mismo archivo';
  if (a.op && a.op.length >= 6 && a.op === b.op) return 'mismo n° de operación';
  if (!mismaCompra || !a.fecha || a.fecha !== b.fecha) return '';
  if (a.hora && b.hora) return a.hora === b.hora ? 'misma fecha y hora: ' + a.fecha + ' ' + a.hora : '';
  return 'misma fecha: ' + a.fecha + ', y no se ve la hora';
}

// La primera fila (otra que la propia) con un comprobante que parece el mismo
function buscarRepetido(datos, filaPropia, filasDeLaCompra, leidos) {
  const filas = Object.keys(leidos).map(Number).filter((f) => f !== filaPropia)
    .sort((x, y) => (filasDeLaCompra.indexOf(y) >= 0) - (filasDeLaCompra.indexOf(x) >= 0) || x - y);
  for (let i = 0; i < filas.length; i++) {
    const motivo = mismoComprobante(datos, leidos[filas[i]], filasDeLaCompra.indexOf(filas[i]) >= 0);
    if (motivo) return { fila: filas[i], motivo: motivo };
  }
  return null;
}

// Lo que sirve para reconocer el comprobante si lo vuelven a mandar: n° de operación, fecha y hora
function datosDelTexto(texto) {
  const plano = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return { op: operacionDe(plano), fecha: fechaDe(plano), hora: horaDe(plano) };
}

// "Número de operación de Mercado Pago 123456789", "Nro. de transacción: AB12-3456", "ID de operación…"
function operacionDe(plano) {
  const etiqueta = '(?:(?:numero|nro\\.?|n[°º]|#)\\s*(?:de\\s*)?(?:operacion|transaccion|comprobante|referencia|control)' +
    '|id\\s*(?:de\\s*)?(?:la\\s*)?(?:operacion|transaccion)' +
    '|codigo\\s*de\\s*(?:operacion|transaccion|referencia|identificacion)' +
    '|operacion\\s*(?:n[°º]|nro\\.?|#))';
  // Entre la etiqueta y el número puede haber texto ("de Mercado Pago") y un salto de línea;
  // el número es la 1ª palabra de 6+ caracteres con algún dígito.
  const re = new RegExp(etiqueta + '[^\\n\\d]{0,30}?(?:\\n[^\\n\\d]{0,5}?)?\\b(?=[a-z-]*\\d)([a-z0-9][a-z0-9-]{5,})', 'g');
  let m;
  while ((m = re.exec(plano))) {
    const op = m[1].replace(/-/g, '');
    if (op.length >= 6 && /\d/.test(op)) return op;
  }
  return '';
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// La 1ª fecha del texto: "19/11/2026", "19-11-26" o "19 de noviembre de 2026" / "19 nov" → "19/11/2026"
function fechaDe(plano) {
  const num = plano.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4}|\d{2})\b/);
  const txt = plano.match(/\b(\d{1,2})\s*(?:de\s*)?(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]*\.?(?:\s*(?:de|del)?\s*(\d{4}))?/);
  const pos = (m) => (m ? m.index : Infinity);
  if (!num && !txt) return '';
  if (pos(num) <= pos(txt)) return normalizarFecha(num[0]);
  const anio = txt[3] || Utilities.formatDate(new Date(), 'America/Argentina/Mendoza', 'yyyy');
  return normalizarFecha(txt[1] + '/' + (MESES.indexOf(txt[2] === 'set' ? 'sep' : txt[2]) + 1) + '/' + anio);
}

// La 1ª hora válida del texto: "14:32", "14:32:10", "9:05 hs" → "14:32"
function horaDe(plano) {
  const re = /\b(\d{1,2}):(\d{2})(?::\d{2})?\b/g;
  let m;
  while ((m = re.exec(plano))) {
    if (Number(m[1]) < 24 && Number(m[2]) < 60) return normalizarHora(m[0]);
  }
  return '';
}

// Ejecutar una vez desde el editor si "Verificar" dice que falta un permiso: hace lo mismo que la
// lectura de comprobantes con un texto de prueba, así Google pide los permisos de Drive y Documentos.
function probarPermisos() {
  const texto = textoDelArchivo(Utilities.newBlob('Prueba de permisos', 'text/plain', 'prueba.txt'));
  Logger.log('Todo bien, se leyó: ' + texto.trim());
}

// "Delf Palacios", "Delfina Palacios", "Delfina Nahir Palacios" o al revés ("Palacios Gomez Delfina")
function esDelfina(texto) {
  const plano = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return /\bdelf(?:ina)?\b[^\n]{0,20}?\bpalacios\b/.test(plano) ||
    /\bpalacios\b[^\n]{0,20}?\bdelf(?:ina)?\b/.test(plano);
}

/* ─────────────── Respaldo: reconocimiento de texto de Drive ─────────────── */

// Reconocimiento de texto de Drive: convierte la imagen o el PDF en un documento temporal y lo lee
function textoDelArchivo(blob) {
  const DOC = 'application/vnd.google-apps.document';
  const nombre = 'ocr-temporal-' + Date.now();
  const doc = Drive.Files.create
    ? Drive.Files.create({ name: nombre, mimeType: DOC }, blob, { ocrLanguage: 'es' })      // Drive API v3
    : Drive.Files.insert({ title: nombre, mimeType: DOC }, blob, { ocr: true, ocrLanguage: 'es' }); // v2
  try {
    return DocumentApp.openById(doc.id).getBody().getText();
  } finally {
    DriveApp.getFileById(doc.id).setTrashed(true);
  }
}

/**
 * Decide con el texto del comprobante. Separada de Drive para poder probarla sola.
 * OK si aparece el monto esperado y la destinataria (nombre o alias), y no dice pendiente/rechazado.
 */
function evaluarTexto(texto, esperado) {
  const plano = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (plano.replace(/\s/g, '').length < 10) return { ok: false, texto: '⚠️ No se pudo leer texto en el comprobante' };

  const montos = montosDe(plano);
  const tieneMonto = montos.some((m) => Math.abs(m - esperado) <= 1);
  // Primero el CVU (solo los dígitos, así coincide aunque el texto lo corte con espacios o guiones).
  // Si no está, alcanza con el nombre: "Delf Palacios", "Delfina Palacios", "Delfina Nahir Palacios",
  // o al revés ("Palacios Gomez Delfina").
  const tieneCvu = plano.replace(/\D/g, '').indexOf(CVU_DESTINO) >= 0;
  const tieneNombre = esDelfina(plano);
  const tieneDestino = tieneCvu || tieneNombre;
  const raro = (plano.match(/\b(pendiente|rechazad[oa]|cancelad[oa]|en proceso|no se pudo)\b/) || [])[0];

  const problemas = [];
  if (!tieneMonto) {
    const vistos = montos.slice(0, 3).map(pesos);
    problemas.push('no aparece ' + pesos(esperado) + (vistos.length ? ' (vi ' + vistos.join(', ') + ')' : ''));
  }
  if (!tieneDestino) problemas.push('no aparece el CVU de Delfina (…' + CVU_DESTINO.slice(-6) + ') ni su nombre');
  if (raro) problemas.push('dice "' + raro + '"');
  if (problemas.length) return { ok: false, texto: '⚠️ ' + problemas.join('; ') };
  return { ok: true, texto: '✅ Leído: ' + pesos(esperado) + (tieneCvu ? ' al CVU de Delfina' : ' a Delfina Palacios') };
}

// Los importes del texto: solo los que tienen "$" (o "ARS") adelante, para no confundir el CUIL,
// el CBU, el número de operación o la fecha con un monto. "$ 35.000", "$35.000,00", "ARS 35000"…
function montosDe(texto) {
  const out = [];
  const re = /(?:\$|\bars)\s*(\d{1,3}(?:[ .,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/g;
  let m;
  while ((m = re.exec(texto))) {
    const sinDecimales = m[1].replace(/[.,]\d{1,2}$/, '');
    out.push(Number(sinDecimales.replace(/[ .,]/g, '')));
  }
  return out;
}

function pesos(n) {
  return '$' + Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function totalDe(entradas) {
  return Object.keys(entradas).reduce((a, c) => a + (Number(entradas[c]) || 0), 0);
}

function claveEntradas(entradas) {
  return Object.keys(entradas).filter((c) => entradas[c] > 0).sort().map((c) => c + '×' + entradas[c]).join('|');
}

function tel7(t) {
  const d = String(t || '').replace(/\D/g, '');
  return d.length >= 7 ? d.slice(-7) : '';
}

function ultimos4(t) {
  const d = String(t || '').replace(/\D/g, '');
  return d.length >= 4 ? d.slice(-4) : '';
}

const PALABRAS_VACIAS = ['de', 'del', 'la', 'las', 'los', 'y', 'e'];
function palabras(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
    .filter((p) => p && PALABRAS_VACIAS.indexOf(p) < 0);
}

function igualNombre(a, b) {
  const A = palabras(a);
  return A.length >= 2 && A.join(' ') === palabras(b).join(' ');
}

function mismoNombre(a, b) {
  const A = palabras(a);
  const B = palabras(b);
  const corto = A.length <= B.length ? A : B;
  const largo = A.length <= B.length ? B : A;
  return corto.length >= 2 && corto.every((p) => largo.indexOf(p) >= 0);
}
