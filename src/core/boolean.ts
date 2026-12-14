/**
 * Boolean Set Expression & SQL JOIN Parser + Evaluator + Code Generator.
 *
 * Supported operators (highest to lowest precedence):
 *  - Grouping:       ( ... )
 *  - Complement:     ! ~ ¬ NOT
 *  - Intersection:   & && ∩ AND
 *  - Difference:     - \ EXCEPT
 *  - Sym-Diff (XOR): ^ Δ XOR
 *  - Union:          | || + ∪ OR
 *
 * Supported SQL JOIN shorthands:
 *  - A INNER JOIN B / A JOIN B                  => A & B
 *  - A LEFT [OUTER] JOIN B                      => A
 *  - A LEFT ANTI JOIN B / A LEFT EXCLUDING ...  => A - B
 *  - A LEFT JOIN B WHERE B IS NULL              => A - B
 *  - A RIGHT [OUTER] JOIN B                     => B
 *  - A RIGHT ANTI JOIN B / WHERE A IS NULL      => B - A
 *  - A FULL [OUTER] JOIN B                      => A | B
 *  - A FULL ANTI JOIN B / WHERE A IS NULL OR B IS NULL => A ^ B
 */

export type BoolNode =
  | { kind: 'set'; name: string }
  | { kind: 'not'; child: BoolNode }
  | { kind: 'and'; left: BoolNode; right: BoolNode }
  | { kind: 'or'; left: BoolNode; right: BoolNode }
  | { kind: 'diff'; left: BoolNode; right: BoolNode }
  | { kind: 'xor'; left: BoolNode; right: BoolNode }
  | { kind: 'const'; value: boolean };

interface Token {
  type: 'ident' | 'lparen' | 'rparen' | 'not' | 'and' | 'or' | 'diff' | 'xor' | 'eof';
  value: string;
}

const SQL_JOIN_RE =
  /^\s*(?:SELECT\s+.+?\s+FROM\s+)?("[^"]+"|'[^']+'|[\w.-]+)\s+(INNER|LEFT(?:\s+OUTER|\s+ANTI|\s+EXCLUDING)?|RIGHT(?:\s+OUTER|\s+ANTI|\s+EXCLUDING)?|FULL(?:\s+OUTER|\s+ANTI|\s+EXCLUDING)?|CROSS)?\s*JOIN\s+("[^"]+"|'[^']+'|[\w.-]+)(?:\s+ON\s+.+?)?(?:\s+WHERE\s+(.+))?\s*;?\s*$/i;

function unquote(s: string): string {
  const trimmed = s.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Translates common SQL JOIN expressions into canonical boolean set expressions.
 * Returns null if the input does not look like a SQL JOIN query.
 */
export function parseSqlJoin(input: string): string | null {
  const match = SQL_JOIN_RE.exec(input);
  if (!match) return null;

  const left = JSON.stringify(unquote(match[1]));
  const joinKind = (match[2] || 'INNER').toUpperCase().replace(/\s+/g, ' ').trim();
  const right = JSON.stringify(unquote(match[3]));
  const whereClause = (match[4] || '').toUpperCase().trim();

  const leftName = unquote(match[1]).toUpperCase();
  const rightName = unquote(match[3]).toUpperCase();
  const leftIsNull =
    whereClause.includes(`${leftName} IS NULL`) ||
    whereClause.includes(`${leftName}.ID IS NULL`) ||
    whereClause.includes(`${leftName}.KEY IS NULL`);
  const rightIsNull =
    whereClause.includes(`${rightName} IS NULL`) ||
    whereClause.includes(`${rightName}.ID IS NULL`) ||
    whereClause.includes(`${rightName}.KEY IS NULL`);

  if (joinKind === 'INNER' || joinKind === 'CROSS') {
    return `${left} & ${right}`;
  }
  if (joinKind.startsWith('LEFT')) {
    if (joinKind.includes('ANTI') || joinKind.includes('EXCLUDING') || rightIsNull) {
      return `${left} - ${right}`;
    }
    return left;
  }
  if (joinKind.startsWith('RIGHT')) {
    if (joinKind.includes('ANTI') || joinKind.includes('EXCLUDING') || leftIsNull) {
      return `${right} - ${left}`;
    }
    return right;
  }
  if (joinKind.startsWith('FULL')) {
    if (
      joinKind.includes('ANTI') ||
      joinKind.includes('EXCLUDING') ||
      (leftIsNull && rightIsNull)
    ) {
      return `${left} ^ ${right}`;
    }
    return `${left} | ${right}`;
  }
  return `${left} & ${right}`;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')' });
      i++;
      continue;
    }
    if (ch === '!' || ch === '~' || ch === '¬') {
      tokens.push({ type: 'not', value: ch });
      i++;
      continue;
    }
    if (ch === '&' || ch === '∩') {
      if (source[i + 1] === '&') i++;
      tokens.push({ type: 'and', value: '&' });
      i++;
      continue;
    }
    if (ch === '|' || ch === '+' || ch === '∪') {
      if (source[i + 1] === '|') i++;
      tokens.push({ type: 'or', value: '|' });
      i++;
      continue;
    }
    if (ch === '-' || ch === '\\') {
      tokens.push({ type: 'diff', value: '-' });
      i++;
      continue;
    }
    if (ch === '^' || ch === 'Δ') {
      tokens.push({ type: 'xor', value: '^' });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let val = '';
      while (i < n && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < n) {
          i++;
        }
        val += source[i++];
      }
      if (i < n) i++; // consume closing quote
      tokens.push({ type: 'ident', value: val });
      continue;
    }
    // Unquoted identifier
    let start = i;
    while (i < n && !/[\s()!~¬&∩|+∪\-\\^Δ"']/.test(source[i])) {
      i++;
    }
    const word = source.slice(start, i);
    const upper = word.toUpperCase();
    if (upper === 'NOT') tokens.push({ type: 'not', value: word });
    else if (upper === 'AND') tokens.push({ type: 'and', value: word });
    else if (upper === 'OR') tokens.push({ type: 'or', value: word });
    else if (upper === 'XOR') tokens.push({ type: 'xor', value: word });
    else if (upper === 'EXCEPT' || upper === 'MINUS') tokens.push({ type: 'diff', value: word });
    else tokens.push({ type: 'ident', value: word });
  }

  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

export function parseBooleanExpr(expr: string): BoolNode {
  const trimmed = expr.trim();
  if (!trimmed) return { kind: 'const', value: false };

  const fromSql = parseSqlJoin(trimmed);
  const tokens = tokenize(fromSql ?? trimmed);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseOr(): BoolNode {
    let left = parseXor();
    while (peek().type === 'or') {
      consume();
      left = { kind: 'or', left, right: parseXor() };
    }
    return left;
  }

  function parseXor(): BoolNode {
    let left = parseDiff();
    while (peek().type === 'xor') {
      consume();
      left = { kind: 'xor', left, right: parseDiff() };
    }
    return left;
  }

  function parseDiff(): BoolNode {
    let left = parseAnd();
    while (peek().type === 'diff') {
      consume();
      left = { kind: 'diff', left, right: parseAnd() };
    }
    return left;
  }

  function parseAnd(): BoolNode {
    let left = parseUnary();
    while (peek().type === 'and') {
      consume();
      left = { kind: 'and', left, right: parseUnary() };
    }
    return left;
  }

  function parseUnary(): BoolNode {
    if (peek().type === 'not') {
      consume();
      return { kind: 'not', child: parseUnary() };
    }
    if (peek().type === 'lparen') {
      consume();
      const inner = parseOr();
      if (peek().type === 'rparen') consume();
      return inner;
    }
    const tok = consume();
    if (tok.type === 'ident') {
      if (tok.value === '*' || tok.value.toUpperCase() === 'ALL' || tok.value === 'U') {
        return { kind: 'const', value: true };
      }
      if (tok.value === '∅' || tok.value.toUpperCase() === 'EMPTY') {
        return { kind: 'const', value: false };
      }
      return { kind: 'set', name: tok.value };
    }
    throw new Error(`Unexpected token "${tok.value || 'EOF'}" in boolean expression "${expr}"`);
  }

  const ast = parseOr();
  if (peek().type !== 'eof') {
    throw new Error(`Unexpected trailing token "${peek().value}" in boolean expression "${expr}"`);
  }
  return ast;
}

/**
 * Evaluates a parsed boolean AST against the set of active set IDs in an atomic zone.
 * Performs case-insensitive fallback matching if an exact ID isn't present.
 */
export function evalBooleanExpr(
  node: BoolNode,
  activeSets: ReadonlySet<string>,
  allSetIds?: readonly string[],
): boolean {
  switch (node.kind) {
    case 'const':
      return node.value;
    case 'set': {
      if (activeSets.has(node.name)) return true;
      if (allSetIds) {
        const lower = node.name.toLowerCase();
        for (const id of activeSets) {
          if (id.toLowerCase() === lower) return true;
        }
      }
      return false;
    }
    case 'not':
      return !evalBooleanExpr(node.child, activeSets, allSetIds);
    case 'and':
      return (
        evalBooleanExpr(node.left, activeSets, allSetIds) &&
        evalBooleanExpr(node.right, activeSets, allSetIds)
      );
    case 'or':
      return (
        evalBooleanExpr(node.left, activeSets, allSetIds) ||
        evalBooleanExpr(node.right, activeSets, allSetIds)
      );
    case 'diff':
      return (
        evalBooleanExpr(node.left, activeSets, allSetIds) &&
        !evalBooleanExpr(node.right, activeSets, allSetIds)
      );
    case 'xor':
      return (
        evalBooleanExpr(node.left, activeSets, allSetIds) !==
        evalBooleanExpr(node.right, activeSets, allSetIds)
      );
  }
}

/**
 * Formats an atomic zone (included sets vs excluded sets) in clean mathematical notation.
 */
export function formatZoneExpression(
  included: readonly string[],
  excluded: readonly string[],
  labels?: ReadonlyMap<string, string>,
): string {
  const name = (id: string) => labels?.get(id) ?? id;
  if (included.length === 0) {
    if (excluded.length === 0) return '∅';
    if (excluded.length === 1) return `¬${name(excluded[0])}`;
    return `¬(${excluded.map(name).join(' ∪ ')})`;
  }
  const inc = included.map(name).join(' ∩ ');
  if (excluded.length === 0) return inc;
  const incWrapped = included.length > 1 ? `(${inc})` : inc;
  const exc = excluded.length > 1 ? `(${excluded.map(name).join(' ∪ ')})` : name(excluded[0]);
  return `${incWrapped} \\ ${exc}`;
}

export interface GeneratedQueries {
  boolean: string;
  math: string;
  sql: string;
  javascript: string;
  python: string;
}

/**
 * Given a list of selected atomic zones (each represented by its included set IDs),
 * produces simplified human-readable Boolean, Math, SQL, JavaScript, and Python queries.
 */
export function selectionToQueries(
  selectedZones: ReadonlyArray<readonly string[]>,
  allSetIds: readonly string[],
): GeneratedQueries {
  if (selectedZones.length === 0) {
    return {
      boolean: 'EMPTY',
      math: '∅',
      sql: '-- No regions selected',
      javascript: '[]',
      python: 'set()',
    };
  }

  // Detect exact 2-set SQL JOIN patterns for crisp developer ergonomics
  if (allSetIds.length === 2) {
    const [A, B] = allSetIds;
    const keys = new Set(selectedZones.map((z) => [...z].sort().join('&')));
    const hasA = keys.has(A);
    const hasB = keys.has(B);
    const hasAB = keys.has([A, B].sort().join('&'));

    if (hasAB && !hasA && !hasB) {
      return {
        boolean: `${A} & ${B}`,
        math: `${A} ∩ ${B}`,
        sql: `SELECT * FROM ${A}\nINNER JOIN ${B} ON ${A}.id = ${B}.id;`,
        javascript: `[...${A}].filter((x) => ${B}.has(x))`,
        python: `${A} & ${B}`,
      };
    }
    if (hasA && hasAB && !hasB) {
      return {
        boolean: A,
        math: A,
        sql: `SELECT * FROM ${A}\nLEFT JOIN ${B} ON ${A}.id = ${B}.id;`,
        javascript: `[...${A}]`,
        python: `${A}`,
      };
    }
    if (hasA && !hasAB && !hasB) {
      return {
        boolean: `${A} - ${B}`,
        math: `${A} \\ ${B}`,
        sql: `SELECT * FROM ${A}\nLEFT JOIN ${B} ON ${A}.id = ${B}.id\nWHERE ${B}.id IS NULL;`,
        javascript: `[...${A}].filter((x) => !${B}.has(x))`,
        python: `${A} - ${B}`,
      };
    }
    if (hasB && hasAB && !hasA) {
      return {
        boolean: B,
        math: B,
        sql: `SELECT * FROM ${A}\nRIGHT JOIN ${B} ON ${A}.id = ${B}.id;`,
        javascript: `[...${B}]`,
        python: `${B}`,
      };
    }
    if (hasB && !hasAB && !hasA) {
      return {
        boolean: `${B} - ${A}`,
        math: `${B} \\ ${A}`,
        sql: `SELECT * FROM ${A}\nRIGHT JOIN ${B} ON ${A}.id = ${B}.id\nWHERE ${A}.id IS NULL;`,
        javascript: `[...${B}].filter((x) => !${A}.has(x))`,
        python: `${B} - ${A}`,
      };
    }
    if (hasA && hasB && hasAB) {
      return {
        boolean: `${A} | ${B}`,
        math: `${A} ∪ ${B}`,
        sql: `SELECT * FROM ${A}\nFULL OUTER JOIN ${B} ON ${A}.id = ${B}.id;`,
        javascript: `[...new Set([...${A}, ...${B}])]`,
        python: `${A} | ${B}`,
      };
    }
    if (hasA && hasB && !hasAB) {
      return {
        boolean: `${A} ^ ${B}`,
        math: `${A} Δ ${B}`,
        sql: `SELECT * FROM ${A}\nFULL OUTER JOIN ${B} ON ${A}.id = ${B}.id\nWHERE ${A}.id IS NULL OR ${B}.id IS NULL;`,
        javascript: `[...${A}].filter((x) => !${B}.has(x)).concat([...${B}].filter((x) => !${A}.has(x)))`,
        python: `${A} ^ ${B}`,
      };
    }
  }

  // General N-set DNF expression builder
  const boolTerms: string[] = [];
  const mathTerms: string[] = [];
  const jsTerms: string[] = [];
  const pyTerms: string[] = [];

  for (const zone of selectedZones) {
    const inc = new Set(zone);
    const exc = allSetIds.filter((id) => !inc.has(id));
    const incList = allSetIds.filter((id) => inc.has(id));

    const bPart = [
      ...incList,
      ...exc.map((e) => `!${e}`),
    ].join(' & ');
    boolTerms.push(selectedZones.length > 1 ? `(${bPart})` : bPart);

    const mPart = formatZoneExpression(incList, exc);
    mathTerms.push(selectedZones.length > 1 ? `(${mPart})` : mPart);

    const jPart = [
      ...incList.map((s) => `${s}.has(x)`),
      ...exc.map((s) => `!${s}.has(x)`),
    ].join(' && ');
    jsTerms.push(`(${jPart})`);

    const pInc = incList.length ? incList.join(' & ') : 'U';
    const pPart = exc.length ? `(${pInc}) - (${exc.join(' | ')})` : pInc;
    pyTerms.push(selectedZones.length > 1 ? `(${pPart})` : pPart);
  }

  const sqlConditions = selectedZones.map((zone) => {
    const inc = new Set(zone);
    return allSetIds
      .map((id) => (inc.has(id) ? `id IN (SELECT id FROM ${id})` : `id NOT IN (SELECT id FROM ${id})`))
      .join(' AND ');
  });

  return {
    boolean: boolTerms.join(' | '),
    math: mathTerms.join(' ∪ '),
    sql: `SELECT * FROM universe\nWHERE (${sqlConditions.join(')\n   OR (')});`,
    javascript: `universe.filter((x) => ${jsTerms.join(' || ')})`,
    python: pyTerms.join(' | '),
  };
}
