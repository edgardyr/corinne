// De las piezas 2D del árbol a mallas cerradas: triángulos para el visor, STL y ZIP para el taller.
import { ShapeUtils, Vector2 } from "three";
import { zipSync, strToU8 } from "fflate";
import { ESCALA, MEDIDAS, aPoligonos, restar } from "./geometria.js";

const aVec = (camino) => camino.map(({ X, Y }) => new Vector2(X, Y));

// Triángulos de un polígono con huecos, en el plano z. Devuelve [[x,y,z] x 3] en enteros de micra.
function tapa(caminos, z, haciaArriba, salida) {
  for (const { exterior, huecos } of aPoligonos(caminos)) {
    const puntos = [exterior, ...huecos].flat();
    for (const [a, b, c] of ShapeUtils.triangulateShape(aVec(exterior), huecos.map(aVec))) {
      const [p, q, r] = [puntos[a], puntos[b], puntos[c]];
      const giro = (q.X - p.X) * (r.Y - p.Y) - (q.Y - p.Y) * (r.X - p.X);
      if (giro === 0) continue;
      const t = (giro > 0) === haciaArriba ? [p, q, r] : [p, r, q];
      salida.push(t.map(({ X, Y }) => [X, Y, z]));
    }
  }
}

function paredes(caminos, z0, z1, salida) {
  // Con el exterior en sentido antihorario y los huecos al revés, la cara mira siempre hacia afuera.
  for (const { exterior, huecos } of aPoligonos(caminos)) {
    for (const anillo of [exterior, ...huecos]) {
      for (let i = 0; i < anillo.length; i++) {
        const a = anillo[i], b = anillo[(i + 1) % anillo.length];
        if (a.X === b.X && a.Y === b.Y) continue;
        salida.push([[a.X, a.Y, z0], [b.X, b.Y, z0], [b.X, b.Y, z1]], [[a.X, a.Y, z0], [b.X, b.Y, z1], [a.X, a.Y, z1]]);
      }
    }
  }
}

// Parte los triángulos que tienen, en mitad de una arista horizontal, un vértice de otro triángulo
// (pasa donde se juntan dos capas distintas), para que cada arista de la malla la compartan
// exactamente dos caras.
function coser(triangulos) {
  const porPlano = new Map();
  for (const t of triangulos) for (const [x, y, z] of t) {
    if (!porPlano.has(z)) porPlano.set(z, new Map());
    porPlano.get(z).set(`${x},${y}`, [x, y]);
  }
  // Puntos de cada plano ordenados por x: así cada arista solo mira los que caen en su tramo.
  const planos = new Map([...porPlano].map(([z, m]) => [z, [...m.values()].sort((a, b) => a[0] - b[0])]));
  const desde = (lista, x) => {
    let lo = 0, hi = lista.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (lista[mid][0] < x) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const salida = [];
  for (const t of triangulos) {
    const pila = [t];
    while (pila.length) {
      const [a, b, c] = pila.pop();
      let partido = false;
      for (const [p, q, r] of [[a, b, c], [b, c, a], [c, a, b]]) {
        if (p[2] !== q[2]) continue;
        const dx = q[0] - p[0], dy = q[1] - p[1];
        const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]);
        const lista = planos.get(p[2]);
        let m = null;
        for (let k = desde(lista, x0); k < lista.length && lista[k][0] <= x1; k++) {
          const [x, y] = lista[k];
          if (y >= y0 && y <= y1 && (x - p[0]) * dy === (y - p[1]) * dx && !(x === p[0] && y === p[1]) && !(x === q[0] && y === q[1])) { m = lista[k]; break; }
        }
        if (m) {
          const medio = [m[0], m[1], p[2]];
          pila.push([p, medio, r], [medio, q, r]);
          partido = true;
          break;
        }
      }
      if (!partido) salida.push([a, b, c]);
    }
  }
  return salida;
}

// Si Clipper descarta una astilla de media micra al restar dos capas con aristas inclinadas,
// las paredes dejan un ciclo cerrado mínimo en ese plano z. Se triangula en sentido opuesto para
// que la malla quede 100 % cerrada sin alterar el volumen.
function sellarCiclos(triangulos) {
  const cuenta = new Map();
  const pt = new Map();
  const clave = ([x, y, z]) => `${x},${y},${z}`;
  for (const t of triangulos) {
    const ks = t.map((v) => { const k = clave(v); pt.set(k, v); return k; });
    for (let j = 0; j < 3; j++) {
      const e = `${ks[j]}>${ks[(j + 1) % 3]}`;
      cuenta.set(e, (cuenta.get(e) || 0) + 1);
    }
  }
  const sig = new Map();
  for (const [e, n] of cuenta) {
    const [a, b] = e.split(">");
    const falta = n - (cuenta.get(`${b}>${a}`) || 0);
    if (falta > 0) {
      if (!sig.has(a)) sig.set(a, []);
      for (let i = 0; i < falta; i++) sig.get(a).push(b);
    }
  }
  if (!sig.size) return triangulos;
  const salida = triangulos.slice();
  const emitir = (nodos) => {
    if (nodos.length < 3) return;
    const vs = nodos.map((k) => pt.get(k));
    if (!vs.every((v) => v[2] === vs[0][2])) return;
    // Elegir el vértice pivote del abanico cuyas diagonales NO coincidan con aristas ya existentes.
    let piv = 0, mejor = Infinity;
    for (let p = 0; p < nodos.length; p++) {
      let choques = 0;
      for (let i = 2; i < nodos.length - 1; i++) {
        const u = nodos[p], v = nodos[(p + i) % nodos.length];
        if (cuenta.has(`${u}>${v}`) || cuenta.has(`${v}>${u}`)) choques++;
      }
      if (choques < mejor) { mejor = choques; piv = p; if (choques === 0) break; }
    }
    const rot = [...vs.slice(piv), ...vs.slice(0, piv)];
    for (let i = 1; i < rot.length - 1; i++) salida.push([rot[0], rot[i + 1], rot[i]]);
  };
  for (const inicio of sig.keys()) {
    while (sig.get(inicio)?.length) {
      const pila = [inicio];
      let pasos = 0;
      while (pila.length && pasos < 256) {
        const u = pila[pila.length - 1];
        const lista = sig.get(u);
        if (!lista || !lista.length) { pila.pop(); continue; }
        const v = lista.pop();
        const idx = pila.indexOf(v);
        if (idx !== -1) {
          emitir(pila.slice(idx));
          pila.length = idx + 1;
        } else {
          pila.push(v);
        }
        pasos++;
      }
    }
  }
  const claveTri = (tri) => {
    const ks = tri.map(clave);
    let m = 0;
    if (ks[1] < ks[m]) m = 1;
    if (ks[2] < ks[m]) m = 2;
    return `${ks[m]}|${ks[(m + 1) % 3]}|${ks[(m + 2) % 3]}`;
  };
  const limpiarOpuestos = (lista) => {
    const bolsas = new Map();
    const out = [];
    for (const tri of lista) {
      const inv = claveTri([tri[0], tri[2], tri[1]]);
      const li = bolsas.get(inv);
      if (li && li.length) out[li.pop()] = null;
      else {
        const k = claveTri(tri);
        if (!bolsas.has(k)) bolsas.set(k, []);
        bolsas.get(k).push(out.length);
        out.push(tri);
      }
    }
    return out.filter(Boolean);
  };
  let res = limpiarOpuestos(salida);
  // Si una diagonal interna de tapa coincide con una arista de pared (count=2, rev=2), voltear
  // esa diagonal entre los dos triángulos coplanares de la tapa elimina la arista no-múltiple.
  const contar = (tris) => {
    const m = new Map();
    for (const tri of tris) {
      const ks = tri.map(clave);
      for (let j = 0; j < 3; j++) { const e = `${ks[j]}>${ks[(j + 1) % 3]}`; m.set(e, (m.get(e) || 0) + 1); }
    }
    return m;
  };
  const c2 = contar(res);
  const duplicadas = new Set();
  for (const [e, n] of c2) if (n > 1) duplicadas.add(e);
  if (duplicadas.size) {
    const giroZ = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    for (const e of duplicadas) {
      const [ka, kb] = e.split(">");
      const inv = `${kb}>${ka}`;
      if ((c2.get(e) || 0) < 2 || (c2.get(inv) || 0) < 2) continue;
      // Buscar un par de triángulos horizontales (mismo z) con ka>kb y kb>ka cuyo cuadrilátero sea convexo.
      const pos = [], neg = [];
      for (let i = 0; i < res.length; i++) {
        const tri = res[i];
        if (!tri || tri[0][2] !== tri[1][2] || tri[0][2] !== tri[2][2]) continue;
        const ks = tri.map(clave);
        for (let j = 0; j < 3; j++) {
          const u = ks[j], v = ks[(j + 1) % 3], w = tri[(j + 2) % 3];
          if (u === ka && v === kb) pos.push({ i, pA: tri[j], pB: tri[(j + 1) % 3], pC: w });
          else if (u === kb && v === ka) neg.push({ i, pD: w });
        }
      }
      const flip = (t1, t2) => {
        const kd = clave(t2.pD), kc = clave(t1.pC);
        if (kd === kc || c2.has(`${kd}>${kc}`) || c2.has(`${kc}>${kd}`)) return false;
        res[t1.i] = [t1.pA, t2.pD, t1.pC];
        res[t2.i] = [t2.pD, t1.pB, t1.pC];
        c2.set(e, c2.get(e) - 1);
        c2.set(inv, c2.get(inv) - 1);
        c2.set(`${kd}>${kc}`, 1);
        c2.set(`${kc}>${kd}`, 1);
        return true;
      };
      let hecho = false;
      voltear: for (const t1 of pos) for (const t2 of neg) {
        if (t1.i === t2.i) continue;
        const s1 = giroZ(t1.pA, t1.pB, t1.pC), s2 = giroZ(t1.pB, t1.pA, t2.pD);
        const n1 = giroZ(t1.pA, t2.pD, t1.pC), n2 = giroZ(t2.pD, t1.pB, t1.pC);
        if (s1 * s2 > 0 && n1 * s1 > 0 && n2 * s1 > 0 && flip(t1, t2)) { hecho = true; break voltear; }
      }
      if (!hecho) {
        voltear2: for (const t1 of pos) for (const t2 of neg) {
          if (t1.i !== t2.i && flip(t1, t2)) break voltear2;
        }
      }
    }
    res = limpiarOpuestos(res);
  }
  return res;
}

// Malla rápida de una sola extrusión para la vista previa 3D en el navegador (sin costuras ni
// capas internas de impresión). Para STL y taller se usa siempre mallaDePieza / mallaDeImpresion.
export function mallaVista(caminos, fondo) {
  const t = [];
  const z1 = Math.round(fondo * ESCALA);
  paredes(caminos, 0, z1, t);
  tapa(caminos, 0, false, t);
  tapa(caminos, z1, true, t);
  const pos = new Float32Array(t.length * 9);
  for (let i = 0; i < t.length; i++) {
    const tri = t[i], o = i * 9;
    pos[o] = tri[0][0] / ESCALA; pos[o + 1] = tri[0][1] / ESCALA; pos[o + 2] = tri[0][2] / ESCALA;
    pos[o + 3] = tri[1][0] / ESCALA; pos[o + 4] = tri[1][1] / ESCALA; pos[o + 5] = tri[1][2] / ESCALA;
    pos[o + 6] = tri[2][0] / ESCALA; pos[o + 7] = tri[2][1] / ESCALA; pos[o + 8] = tri[2][2] / ESCALA;
  }
  return pos;
}

// Malla cerrada de una pieza hecha de capas apiladas: [{ z0, z1, caminos }], de abajo hacia arriba.
// Devuelve las posiciones de los triángulos en milímetros (nueve números por triángulo).
export function mallaDePieza(capas) {
  const t = [];
  const z = (v) => Math.round(v * ESCALA);
  capas.forEach((capa, i) => {
    paredes(capa.caminos, z(capa.z0), z(capa.z1), t);
    if (i === 0) tapa(capa.caminos, z(capa.z0), false, t);
    const siguiente = capas[i + 1];
    if (!siguiente) tapa(capa.caminos, z(capa.z1), true, t);
    else {
      // Si la capa ya trae calculado lo que le sobra y lo que le falta frente a la de encima, se usa.
      tapa(capa.sobraArriba || restar(capa.caminos, siguiente.caminos), z(capa.z1), true, t);
      tapa(capa.faltaArriba || restar(siguiente.caminos, capa.caminos), z(capa.z1), false, t);
    }
  });
  const cosidos = sellarCiclos(coser(t));
  const pos = new Float32Array(cosidos.length * 9);
  cosidos.forEach((tri, i) => tri.forEach((p, j) => p.forEach((v, k) => { pos[i * 9 + j * 3 + k] = v / ESCALA; })));
  return pos;
}

// La pieza tal como va en la cama: con el frente (la cara que se ve) contra la placa, que es la que
// mejor acabado deja. Es un giro de media vuelta de la pieza armada, no un espejo. La base ancha ya
// viene acostada sobre su cara de abajo.
export function mallaDeImpresion(pieza) {
  if (pieza.capasImpresion) return mallaDePieza(pieza.capasImpresion);
  const pos = mallaDePieza(pieza.capas);
  const fondo = pieza.capas.at(-1).z1;
  for (let i = 0; i < pos.length; i += 3) { pos[i + 1] = -pos[i + 1]; pos[i + 2] = fondo - pos[i + 2]; }
  return pos;
}

// Cuenta las aristas que no comparten exactamente dos caras en sentidos opuestos. Cero = malla cerrada.
export function aristasAbiertas(pos) {
  const cuenta = new Map();
  const clave = (i) => `${Math.round(pos[i] * ESCALA)},${Math.round(pos[i + 1] * ESCALA)},${Math.round(pos[i + 2] * ESCALA)}`;
  for (let i = 0; i < pos.length; i += 9) {
    const v = [clave(i), clave(i + 3), clave(i + 6)];
    for (let j = 0; j < 3; j++) {
      const k = `${v[j]}>${v[(j + 1) % 3]}`;
      cuenta.set(k, (cuenta.get(k) || 0) + 1);
    }
  }
  let abiertas = 0;
  for (const [k, n] of cuenta) {
    const [a, b] = k.split(">");
    if (n !== 1 || cuenta.get(`${b}>${a}`) !== 1) abiertas++;
  }
  return abiertas;
}

export function volumen(pos) {
  let v = 0;
  for (let i = 0; i < pos.length; i += 9) {
    v += pos[i] * (pos[i + 4] * pos[i + 8] - pos[i + 5] * pos[i + 7])
      - pos[i + 1] * (pos[i + 3] * pos[i + 8] - pos[i + 5] * pos[i + 6])
      + pos[i + 2] * (pos[i + 3] * pos[i + 7] - pos[i + 4] * pos[i + 6]);
  }
  return v / 6;
}

// STL binario, en milímetros.
export function aStl(pos, titulo = "arbol") {
  const n = pos.length / 9;
  const datos = new DataView(new ArrayBuffer(84 + n * 50));
  Array.from(titulo.slice(0, 79)).forEach((ch, i) => datos.setUint8(i, ch.charCodeAt(0) & 127));
  datos.setUint32(80, n, true);
  for (let i = 0; i < n; i++) {
    const p = pos.subarray(i * 9, i * 9 + 9);
    const u = [p[3] - p[0], p[4] - p[1], p[5] - p[2]], w = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
    const nx = u[1] * w[2] - u[2] * w[1], ny = u[2] * w[0] - u[0] * w[2], nz = u[0] * w[1] - u[1] * w[0];
    const largo = Math.hypot(nx, ny, nz) || 1;
    const o = 84 + i * 50;
    [nx / largo, ny / largo, nz / largo, ...p].forEach((v, j) => datos.setFloat32(o + j * 4, v, true));
  }
  return new Uint8Array(datos.buffer);
}

const sinTildes = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Nombre de archivo de cada pieza: orden de arriba hacia abajo, qué es y su color.
export function nombreDeArchivo(pieza, orden, nombreColor) {
  const que = pieza.tipo === "fila" ? `fila${pieza.fila}-${sinTildes(pieza.texto)}` : pieza.tipo === "ano" ? `ano-${sinTildes(pieza.texto)}` : pieza.tipo === "base" ? "base" : "estrella";
  return `${String(orden).padStart(2, "0")}-${que}-${sinTildes(nombreColor).toLowerCase()}.stl`;
}

// ZIP para el taller: un STL por pieza y una hoja de texto con medidas, colores y cómo se imprime.
export function zipDeTaller(arbol, { nombreColor, titulo, notas = [] }) {
  const archivos = {};
  const lineas = [titulo, "", `Alto ${arbol.alto.toFixed(1)} mm, ancho ${arbol.ancho.toFixed(1)} mm, fondo ${arbol.fondo} mm${arbol.fondoBase > arbol.fondo ? ` (la base, ${arbol.fondoBase} mm, centrada)` : ""}.`, "", "Piezas, de arriba hacia abajo:"];
  const porColor = new Map();
  arbol.piezas.forEach((p, i) => {
    const color = nombreColor(p.color);
    const nombre = nombreDeArchivo(p, i + 1, color);
    archivos[nombre] = aStl(mallaDeImpresion(p), nombre);
    const ancho = p.caja.x1 - p.caja.x0, alto = p.caja.y1 - p.caja.y0;
    let linea = `- ${nombre}: ${ancho.toFixed(1)} x ${alto.toFixed(1)} mm`;
    if (p.tipo === "base") linea = `- ${nombre}: tabla de ${ancho.toFixed(1)} x ${p.fondo} mm y ${alto.toFixed(1)} de alto; se imprime acostada y encaja en cola de milano debajo, centrada (sobresale ${-p.atras} mm por delante y por detrás)`;
    if (p.altoLetra) linea += `, letra de ${p.altoLetra.toFixed(1)} mm`;
    if (p.contacto != null) linea += `, apoya ${p.contacto.toFixed(1)} mm sobre la de abajo`;
    if (p.acoples) linea += `, ${p.acoples.n === 1 ? "1 pestaña" : p.acoples.n + " pestañas"} de ${p.acoples.ancho.toFixed(1)} x ${p.acoples.alto.toFixed(1)} mm que entran en la pieza de abajo`;
    lineas.push(linea);
    if (!porColor.has(color)) porColor.set(color, []);
    porColor.get(color).push(nombre);
  });
  const hTxt = MEDIDAS.acopleHolguraAno.toFixed(2).replace(".", ",");
  lineas.push("", "Los STL ya vienen con el frente contra la placa: no hay que girarlos.",
    `Todas las piezas (estrella, nombres, año y base) encajan en cola de milano simétrica (${hTxt} mm de holgura por lado), sin pegamento y ocultas detrás del frente.`,
    "Para armar, desliza cada pieza de arriba desde atrás hacia adelante hasta el tope frontal (o desliza la base y el año desde el frente hacia atrás).");
  lineas.push("", "Placas (una por color):");
  for (const [color, lista] of porColor) lineas.push(`- ${color}: ${lista.join(", ")}`);
  lineas.push("", ...notas);
  archivos["LEEME.txt"] = strToU8(lineas.join("\n") + "\n");
  return zipSync(archivos, { level: 6 });
}
