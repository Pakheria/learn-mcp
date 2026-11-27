/**
 * Splits a .sql file into single statements.
 *
 * The Neon HTTP driver sends one statement per request, so a migration file
 * has to be split before it can run in a transaction. A plain split(";") would
 * break on a semicolon inside a quoted string or a comment, so this walks the
 * text and tracks quotes, dollar quotes and comments.
 */
export function splitStatements(source) {
  const statements = [];
  let current = "";
  let index = 0;

  while (index < source.length) {
    const char = source[index];
    const rest = source.slice(index);

    if (char === "-" && source[index + 1] === "-") {
      const end = source.indexOf("\n", index);
      const stop = end === -1 ? source.length : end + 1;
      current += source.slice(index, stop);
      index = stop;
      continue;
    }

    if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? source.length : end + 2;
      current += source.slice(index, stop);
      index = stop;
      continue;
    }

    if (char === "'") {
      let stop = index + 1;
      while (stop < source.length) {
        if (source[stop] === "'" && source[stop + 1] === "'") {
          stop += 2;
        } else if (source[stop] === "'") {
          stop += 1;
          break;
        } else {
          stop += 1;
        }
      }
      current += source.slice(index, stop);
      index = stop;
      continue;
    }

    if (char === '"') {
      let stop = index + 1;
      while (stop < source.length) {
        if (source[stop] === '"' && source[stop + 1] === '"') {
          stop += 2;
        } else if (source[stop] === '"') {
          stop += 1;
          break;
        } else {
          stop += 1;
        }
      }
      current += source.slice(index, stop);
      index = stop;
      continue;
    }

    if (char === "$") {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(rest);
      if (tag) {
        const end = source.indexOf(tag[0], index + tag[0].length);
        const stop = end === -1 ? source.length : end + tag[0].length;
        current += source.slice(index, stop);
        index = stop;
        continue;
      }
    }

    if (char === ";") {
      if (current.trim() !== "") statements.push(current.trim());
      current = "";
      index += 1;
      continue;
    }

    current += char;
    index += 1;
  }

  if (current.trim() !== "") statements.push(current.trim());
  return statements;
}
