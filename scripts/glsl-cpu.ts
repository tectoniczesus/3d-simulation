/**
 * A small GLSL ES 3.0 compiler for the CPU: type-checks a library of plain functions as
 * strictly as a GPU driver would (no implicit int -> float, matching vector sizes,
 * reserved words, undeclared names, missing returns) and turns them into JavaScript.
 *
 * Used to check and preview the painterly shaders without a browser. It covers the
 * subset src/style/glsl.ts is written in: functions, float/int/bool/vec2-4, swizzles,
 * if / for / return, and the common built-ins. Anything else is reported as an error.
 */
type T = string;
interface Ex {
  t: T;
  js: string;
  /** swizzle count when assignable, for writes */
  lv?: { base: string; idx: number[]; vec: boolean };
}
interface Fn {
  ret: T;
  params: { t: T; name: string; q: string }[];
}

const RESERVED = new Set(
  ('attribute varying coherent restrict readonly writeonly resource atomic_uint noperspective patch sample subroutine common partition active asm class union enum typedef template this goto ' +
    'inline noinline volatile public static extern external interface long short double half fixed unsigned superp input output filter sizeof cast namespace using flat smooth centroid ' +
    'uniform layout in out inout const struct precision lowp mediump highp switch case default while do discard invariant').split(' '),
);
const TYPES = new Set(['void', 'float', 'int', 'bool', 'vec2', 'vec3', 'vec4', 'ivec2', 'mat4', 'sampler2D']);
const size = (t: T) => (/^vec\d$/.test(t) ? +t[3] : 1);
const vec = (n: number) => (n === 1 ? 'float' : `vec${n}`);

// runtime: scalars are numbers, vectors are arrays
type V = number | number[];
const m1 = (f: (a: number) => number) => (a: V) => (typeof a === 'number' ? f(a) : a.map(f));
const at = (a: V, i: number) => (typeof a === 'number' ? a : a[i]);
const mN = (f: (...a: number[]) => number) => (...a: V[]) => {
  const v = a.find((x) => typeof x !== 'number') as number[] | undefined;
  return v ? v.map((_, i) => f(...a.map((x) => at(x, i)))) : f(...(a as number[]));
};
const fr = Math.fround;
export const RT = {
  add: mN((a, b) => a + b),
  sub: mN((a, b) => a - b),
  mul: mN((a, b) => a * b),
  div: mN((a, b) => a / b),
  neg: m1((a) => -a),
  dot: (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0),
  length: (a: V) => (typeof a === 'number' ? Math.abs(a) : Math.hypot(...a)),
  reflect: (i: number[], n: number[]) => {
    const d = 2 * i.reduce((s, v, k) => s + v * n[k], 0);
    return i.map((v, k) => v - d * n[k]);
  },
  normalize: (a: number[]) => {
    const l = Math.hypot(...a);
    return a.map((x) => x / l);
  },
  cat: (...a: V[]) => a.flat() as number[],
  splat: (a: number, n: number) => new Array(n).fill(a),
  fn: {
    floor: m1(Math.floor),
    ceil: m1(Math.ceil),
    fract: m1((a) => fr(a) - Math.floor(fr(a))),
    abs: m1(Math.abs),
    sign: m1(Math.sign),
    sqrt: m1(Math.sqrt),
    sin: m1(Math.sin),
    cos: m1(Math.cos),
    acos: m1(Math.acos),
    exp: m1(Math.exp),
    exp2: m1((a) => 2 ** a),
    log2: m1(Math.log2),
    pow: mN((a, b) => a ** b),
    mod: mN((a, b) => a - b * Math.floor(a / b)),
    min: mN(Math.min),
    max: mN(Math.max),
    clamp: mN((x, a, b) => Math.min(Math.max(x, a), b)),
    mix: mN((a, b, t) => a + (b - a) * t),
    step: mN((e, x) => (x < e ? 0 : 1)),
    smoothstep: mN((a, b, x) => {
      const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
      return t * t * (3 - 2 * t);
    }),
  } as Record<string, (...a: never[]) => V>,
};
const UNARY = new Set('floor ceil fract abs sign sqrt sin cos acos exp exp2 log2'.split(' '));

export function compileGLSL(src: string, given: Record<string, string> = {}): Record<string, (...a: never[]) => never> {
  const lineOf = (p: number) => src.slice(0, p).split('\n').length;
  // --- tokens
  const toks: { s: string; p: number }[] = [];
  const re = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|\s+|((?:\d+\.\d*|\.\d+)(?:e[+-]?\d+)?|\d+|[A-Za-z_]\w*|\+\+|--|[-+*\/]=|[<>=!]=|&&|\|\||[-+*\/<>=!?:;,.(){}[\]])/y;
  for (let p = 0; p < src.length; ) {
    re.lastIndex = p;
    const m = re.exec(src);
    if (!m) throw new Error(`line ${lineOf(p)}: unexpected '${src[p]}'`);
    if (m[1]) toks.push({ s: m[1], p });
    p = re.lastIndex;
  }
  let i = 0;
  const fail = (msg: string): never => {
    const p = toks[Math.min(i, toks.length - 1)].p;
    throw new Error(`GLSL line ${lineOf(p)}: ${msg}\n    ${src.split('\n')[lineOf(p) - 1].trim()}`);
  };
  const peek = (k = 0) => toks[i + k]?.s;
  const next = () => toks[i++]?.s;
  const eat = (s: string) => (peek() === s ? (i++, true) : false);
  const need = (s: string) => eat(s) || fail(`expected '${s}', got '${peek()}'`);
  const ident = () => {
    const s = next()!;
    if (!/^[A-Za-z_]\w*$/.test(s) || TYPES.has(s)) return fail(`bad name '${s}'`);
    if (RESERVED.has(s)) return fail(`'${s}' is a reserved word`);
    if (s.startsWith('gl_') || s.includes('__')) return fail(`reserved name '${s}'`);
    return s;
  };

  const fns = new Map<string, Fn[]>();
  /** uniforms, varyings and pipeline variables: checked, but only functions can be run */
  const globals = new Map<string, { t: T; ro: boolean }>(Object.entries(given).map(([n, t]) => [n, { t, ro: t.startsWith('const ') }]));
  for (const g of globals.values()) g.t = g.t.replace('const ', '');
  let scopes: Map<string, { t: T; ro: boolean }>[] = [];
  const find = (n: string) => {
    for (let k = scopes.length - 1; k >= 0; k--) if (scopes[k].has(n)) return scopes[k].get(n)!;
    if (globals.has(n)) return globals.get(n)!;
    return fail(`'${n}' is not declared`);
  };
  const declare = (n: string, t: T, ro = false) => {
    if (scopes[scopes.length - 1].has(n)) fail(`'${n}' is declared twice`);
    scopes[scopes.length - 1].set(n, { t, ro });
  };

  const arith = (op: string, a: Ex, b: Ex): Ex => {
    const name = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div' }[op]!;
    if (a.t === 'bool' || b.t === 'bool') fail(`'${op}' on a bool`);
    if (a.t === 'int' || b.t === 'int') {
      if (a.t !== b.t) fail(`'${op}' mixes ${a.t} and ${b.t}`);
      return { t: 'int', js: op === '/' ? `Math.trunc(${a.js} / ${b.js})` : `(${a.js} ${op} ${b.js})` };
    }
    if (a.t !== b.t && a.t !== 'float' && b.t !== 'float') fail(`'${op}' mixes ${a.t} and ${b.t}`);
    const t = a.t === 'float' ? b.t : a.t;
    return { t, js: t === 'float' ? `(${a.js} ${op} ${b.js})` : `$.${name}(${a.js}, ${b.js})` };
  };

  const callFn = (name: string, args: Ex[]): Ex => {
    const js = args.map((a) => a.js).join(', ');
    const ts = args.map((a) => a.t).join(', ');
    if (TYPES.has(name)) {
      const n = size(name);
      if (!args.length) fail(`${name}() without arguments`);
      if (name === 'float') return args.length === 1 && size(args[0].t) === 1 ? { t: 'float', js: `Number(${js})` } : fail(`float(${ts})`);
      if (name === 'int') return args.length === 1 && size(args[0].t) === 1 ? { t: 'int', js: `Math.trunc(${js})` } : fail(`int(${ts})`);
      if (name === 'ivec2' && ts === 'vec2') return { t: 'ivec2', js: `$.ivec(${js})` };
      if (!name.startsWith('vec')) return fail(`${name}(${ts})`);
      if (args.length === 1 && size(args[0].t) === 1) return { t: name, js: `$.splat(${js}, ${n})` };
      const total = args.reduce((s, a) => s + size(a.t), 0);
      if (total !== n) fail(`${name}(${ts}): ${total} components instead of ${n}`);
      return { t: name, js: `$.cat(${js})` };
    }
    // pipeline functions: checked for their types only
    if (name === 'fwidth' && args.length === 1 && (ts === 'float' || /^vec\d$/.test(ts))) return { t: ts, js: `$.fwidth(${js})` };
    if (name === 'texture' && ts === 'sampler2D, vec2') return { t: 'vec4', js: `$.texture(${js})` };
    if (name === 'texelFetch' && ts === 'sampler2D, ivec2, int') return { t: 'vec4', js: `$.texelFetch(${js})` };
    if (name === 'sRGBTransferOETF' && ts === 'vec4') return { t: 'vec4', js: `$.oetf(${js})` };
    if (name === 'inverseTransformDirection' && ts === 'vec3, mat4') return { t: 'vec3', js: `$.itd(${js})` };
    if (name === 'saturate' && ts === 'float') return { t: 'float', js: `$.fn.clamp(${js}, 0, 1)` };
    const user = fns.get(name);
    if (user) {
      const f = user.find((u) => u.params.length === args.length && u.params.every((p, k) => p.t === args[k].t));
      if (!f) return fail(`no ${name}(${ts})`);
      const parts = f.params.map((p, k) => {
        if (p.q === 'in') return args[k].js;
        if (!args[k].lv || args[k].lv!.idx.length || size(p.t) === 1) fail(`argument ${k + 1} of ${name} must be a whole vector variable`);
        return args[k].js;
      });
      return { t: f.ret, js: `${name}(${parts.join(', ')})` };
    }
    const isF = (t: T) => t === 'float' || t.startsWith('vec');
    if (!args.every((a) => isF(a.t))) fail(`${name}(${ts})`);
    const same = args.every((a) => a.t === args[0].t);
    const n = args.length;
    if (UNARY.has(name) && n === 1) return { t: args[0].t, js: `$.fn.${name}(${js})` };
    if (name === 'length' && n === 1) return { t: 'float', js: `$.length(${js})` };
    if (name === 'normalize' && n === 1 && args[0].t !== 'float') return { t: args[0].t, js: `$.normalize(${js})` };
    if (name === 'reflect' && n === 2 && same && args[0].t !== 'float') return { t: args[0].t, js: `$.reflect(${js})` };
    if (name === 'dot' && n === 2 && same && args[0].t !== 'float') return { t: 'float', js: `$.dot(${js})` };
    if (name === 'pow' && n === 2 && same) return { t: args[0].t, js: `$.fn.pow(${js})` };
    if (['mod', 'min', 'max'].includes(name) && n === 2 && (same || args[1].t === 'float')) return { t: args[0].t, js: `$.fn.${name}(${js})` };
    if (name === 'step' && n === 2 && (same || args[0].t === 'float')) return { t: args[1].t, js: `$.fn.step(${js})` };
    if (name === 'clamp' && n === 3 && (same || (args[1].t === 'float' && args[2].t === 'float'))) return { t: args[0].t, js: `$.fn.clamp(${js})` };
    if (name === 'mix' && n === 3 && args[0].t === args[1].t && (same || args[2].t === 'float')) return { t: args[0].t, js: `$.fn.mix(${js})` };
    if (name === 'smoothstep' && n === 3 && args[0].t === args[1].t && (same || args[0].t === 'float')) return { t: args[2].t, js: `$.fn.smoothstep(${js})` };
    return fail(`no function ${name}(${ts})`);
  };

  const primary = (): Ex => {
    const s = next()!;
    if (s === '(') {
      const e = expr();
      need(')');
      return { t: e.t, js: `(${e.js})` };
    }
    if (/^\d+$/.test(s)) return { t: 'int', js: s };
    if (/^[\d.]/.test(s)) return { t: 'float', js: String(parseFloat(s)) };
    if (s === 'true' || s === 'false') return { t: 'bool', js: s };
    if (!/^[A-Za-z_]/.test(s)) {
      i--;
      return fail(`unexpected '${s}'`);
    }
    if (peek() === '(') {
      i++;
      const args: Ex[] = [];
      if (!eat(')')) {
        do args.push(expr());
        while (eat(','));
        need(')');
      }
      return callFn(s, args);
    }
    const v = find(s);
    return { t: v.t, js: s, lv: v.ro ? undefined : { base: s, idx: [], vec: size(v.t) > 1 } };
  };
  const postfix = (): Ex => {
    let e = primary();
    while (peek() === '.' || peek() === '[') {
      if (eat('[')) {
        const k = expr();
        if (k.t !== 'int') fail(`index of type ${k.t}`);
        need(']');
        const arr = e.t.endsWith('[]');
        if (!arr && size(e.t) === 1) fail(`[] on ${e.t}`);
        e = { t: arr ? e.t.slice(0, -2) : 'float', js: `${e.js}[${k.js}]` };
        continue;
      }
      i++;
      const s = next()!;
      const n = size(e.t);
      const set = ['xyzw', 'rgba'].find((k) => [...s].every((c) => k.includes(c)));
      if (!set || n === 1 || s.length > 4) return fail(`bad swizzle .${s} on ${e.t}`);
      const idx = [...s].map((c) => set.indexOf(c));
      if (idx.some((k) => k >= n)) fail(`.${s} on ${e.t}`);
      const lv = e.lv && !e.lv.idx.length ? { base: e.lv.base, idx, vec: s.length > 1 } : undefined;
      e = s.length === 1 ? { t: 'float', js: `${e.js}[${idx[0]}]`, lv } : { t: vec(s.length), js: `((v) => [${idx.map((k) => `v[${k}]`)}])(${e.js})`, lv };
    }
    return e;
  };
  const unary = (): Ex => {
    if (eat('-')) {
      const e = unary();
      if (e.t === 'bool') fail('minus on a bool');
      return { t: e.t, js: size(e.t) > 1 ? `$.neg(${e.js})` : `(-${e.js})` };
    }
    if (eat('!')) {
      const e = unary();
      if (e.t !== 'bool') fail(`! on ${e.t}`);
      return { t: 'bool', js: `(!${e.js})` };
    }
    return postfix();
  };
  const LEVELS = [['||'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/']];
  const binary = (l: number): Ex => {
    if (l === LEVELS.length) return unary();
    let a = binary(l + 1);
    while (LEVELS[l].includes(peek()!)) {
      const op = next()!;
      const b = binary(l + 1);
      if (l >= 4) a = arith(op, a, b);
      else if (l < 2) {
        if (a.t !== 'bool' || b.t !== 'bool') fail(`'${op}' on ${a.t} and ${b.t}`);
        a = { t: 'bool', js: `(${a.js} ${op} ${b.js})` };
      } else {
        if (a.t !== b.t || size(a.t) > 1 || (l === 3 && a.t === 'bool')) fail(`'${op}' on ${a.t} and ${b.t}`);
        a = { t: 'bool', js: `(${a.js} ${op} ${b.js})` };
      }
    }
    return a;
  };
  function expr(): Ex {
    const c = binary(0);
    if (!eat('?')) return c;
    if (c.t !== 'bool') fail(`?: on ${c.t}`);
    const a = expr();
    need(':');
    const b = expr();
    if (a.t !== b.t) fail(`?: mixes ${a.t} and ${b.t}`);
    return { t: a.t, js: `(${c.js} ? ${a.js} : ${b.js})` };
  }

  // --- statements. Returns JS and whether it always returns.
  let ret: T = 'void';
  const fresh = (e: Ex) => (size(e.t) > 1 ? `(${e.js}).slice()` : e.js);
  const simple = (): string => {
    const cst = eat('const');
    if (TYPES.has(peek()!) && peek(1) !== '(') {
      const t = next()!;
      const out: string[] = [];
      do {
        const n = ident();
        need('=');
        const e = expr();
        if (e.t !== t) fail(`${t} ${n} = ${e.t}`);
        declare(n, t, cst);
        out.push(`let ${n} = ${fresh(e)}`);
      } while (eat(','));
      return out.join('; ');
    }
    const a = postfix();
    if (!a.lv) return fail(`can't assign to this`);
    const op = next()!;
    let v: Ex;
    if (op === '++' || op === '--') v = arith(op[0], a, { t: a.t, js: '1' });
    else if (op === '=') v = expr();
    else if (['+=', '-=', '*=', '/='].includes(op)) v = arith(op[0], a, expr());
    else return fail(`unexpected '${op}'`);
    if (v.t !== a.t) fail(`assigning ${v.t} to ${a.t}`);
    const { base, idx, vec: isVec } = a.lv;
    if (!isVec) return `${a.js} = ${v.js}`;
    const ii = idx.length ? idx : [...Array(size(a.t)).keys()];
    return `{ const v = ${v.js}; ${ii.map((_, j) => `const c${j} = v[${j}];`).join(' ')} ${ii.map((k, j) => `${base}[${k}] = c${j};`).join(' ')} }`;
  };
  const block = (): { js: string; ends: boolean } => {
    scopes.push(new Map());
    let js = '';
    let ends = false;
    while (!eat('}')) {
      if (i >= toks.length) fail('missing }');
      const s = statement();
      js += s.js + '\n';
      ends = ends || s.ends;
    }
    scopes.pop();
    return { js: `{\n${js}}`, ends };
  };
  const statement = (): { js: string; ends: boolean } => {
    if (eat('{')) return block();
    if (eat('if')) {
      need('(');
      const c = expr();
      if (c.t !== 'bool') fail(`if (${c.t})`);
      need(')');
      const a = statement();
      if (!eat('else')) return { js: `if (${c.js}) {${a.js}}`, ends: false };
      const b = statement();
      return { js: `if (${c.js}) {${a.js}} else {${b.js}}`, ends: a.ends && b.ends };
    }
    if (eat('for')) {
      need('(');
      scopes.push(new Map());
      const init = simple();
      need(';');
      const c = expr();
      if (c.t !== 'bool') fail(`for (; ${c.t};)`);
      need(';');
      const step = simple();
      need(')');
      const body = statement();
      scopes.pop();
      return { js: `for (${init}; ${c.js}; ${step.replace(/^\{|\}$/g, '')}) {${body.js}}`, ends: false };
    }
    if (eat('return')) {
      const e = expr();
      if (e.t !== ret) fail(`returns ${e.t} instead of ${ret}`);
      need(';');
      return { js: `return ${e.js};`, ends: true };
    }
    for (const w of ['break', 'continue', 'discard'])
      if (eat(w)) {
        need(';');
        return { js: w === 'discard' ? 'throw $.discard;' : `${w};`, ends: w === 'discard' };
      }
    const js = simple() + ';';
    need(';');
    return { js, ends: false };
  };

  let out = '';
  while (i < toks.length) {
    if (eat('uniform') || eat('varying')) {
      const t = next()!;
      if (!TYPES.has(t)) fail(`bad type '${t}'`);
      const n = ident();
      if (globals.has(n)) fail(`'${n}' is declared twice`);
      const arr = eat('[');
      if (arr) {
        next();
        need(']');
      }
      need(';');
      globals.set(n, { t: t + (arr ? '[]' : ''), ro: true });
      continue;
    }
    ret = next()!;
    if (!TYPES.has(ret)) fail(`expected a function, got '${ret}'`);
    const name = ident();
    need('(');
    const params: Fn['params'] = [];
    scopes = [new Map()];
    if (!eat(')')) {
      do {
        const q = eat('inout') ? 'inout' : eat('out') ? 'out' : (eat('in'), 'in');
        const t = next()!;
        if (!TYPES.has(t)) fail(`bad type '${t}'`);
        const n = ident();
        declare(n, t);
        params.push({ t, name: n, q });
      } while (eat(','));
      need(')');
    }
    need('{');
    const body = block();
    if (!body.ends && ret !== 'void') {
      i--;
      fail(`${name} can end without returning`);
    }
    fns.set(name, [...(fns.get(name) ?? []), { ret, params }]);
    const copies = params.filter((p) => p.q === 'in' && size(p.t) > 1).map((p) => `${p.name} = ${p.name}.slice();`);
    out += `function ${name}(${params.map((p) => p.name).join(', ')}) {\n${copies.join(' ')}\n${body.js}\n}\n`;
  }
  return new Function('$', `${out}\nreturn { ${[...fns.keys()].join(', ')} };`)(RT);
}
