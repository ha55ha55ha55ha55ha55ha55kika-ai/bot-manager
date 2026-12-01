// Parses lines like "/взгляд 90" or "/бот создать Bot1" into { command, args }.
export function parseCommand(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('/')) return null;

  const parts = trimmed.slice(1).split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;

  const head = parts[0].toLowerCase();

  // Two-word commands get folded into a single command name.
  if (head === 'бот' && parts[1]?.toLowerCase() === 'создать') {
    return { command: 'бот_создать', args: [parts.slice(2).join(' ')] };
  }
  if (head === 'бот') {
    return { command: 'бот_переключить', args: [parts.slice(1).join(' ')] };
  }
  if (head === 'удар' && parts[1]?.toLowerCase() === 'выкл') {
    return { command: 'удар_выкл', args: [] };
  }
  if (head === 'удар-моб' && parts[1]?.toLowerCase() === 'вкл') {
    return { command: 'удар-моб_вкл', args: [] };
  }
  if (head === 'удар-моб' && parts[1]?.toLowerCase() === 'выкл') {
    return { command: 'удар-моб_выкл', args: [] };
  }
  if (head === 'шифт' && parts[1]?.toLowerCase() === 'выкл') {
    return { command: 'шифт_выкл', args: [] };
  }
  if (head === 'следуй' && parts[1]?.toLowerCase() === 'выкл') {
    return { command: 'следуй_выкл', args: [] };
  }
  if (head === 'вьювер' && ['выкл', 'стоп'].includes(parts[1]?.toLowerCase())) {
    return { command: 'вьювер_выкл', args: [] };
  }
  if (head === 'инвентарь' && ['выкл', 'стоп'].includes(parts[1]?.toLowerCase())) {
    return { command: 'инвентарь_выкл', args: [] };
  }
  if (head === 'панель' && ['выкл', 'стоп'].includes(parts[1]?.toLowerCase())) {
    return { command: 'панель_выкл', args: [] };
  }
  if (head === 'чат') {
    return { command: 'чат', args: [parts.slice(1).join(' ')] };
  }
  if (head === 'ферма') {
    const sub = (parts[1] || '').toLowerCase();
    if (['выкл', 'выключить', 'стоп'].includes(sub)) {
      return { command: 'ферма_выкл', args: [] };
    }
    if (['список', 'лист', 'list'].includes(sub)) {
      return { command: 'ферма_список', args: [] };
    }
    if (['привязать', 'сундук', 'chest'].includes(sub)) {
      return { command: 'ферма_привязать', args: parts.slice(2) };
    }
    if (['пуск', 'старт', 'start'].includes(sub)) {
      return { command: 'ферма_пуск', args: parts.slice(2) };
    }
  }

  // "/общ-<команда> ..." repeats <команда> for every созданный бот.
  // Rebuilds "/<команда> ...остаток" and parses it recursively so it folds
  // exactly like the direct command would (e.g. "/общ-чат /tpa X" -> "чат").
  if (head.startsWith('общ-') && head.length > 'общ-'.length) {
    const subHead = head.slice('общ-'.length);
    const rest = parts.slice(1).join(' ');
    const subLine = rest ? `/${subHead} ${rest}` : `/${subHead}`;
    const subParsed = parseCommand(subLine);
    return { command: 'общ', args: [subParsed] };
  }

  return { command: head, args: parts.slice(1) };
}
