// 按标题与正文摘要去重；只读，不写回笔记库
export type Note = { id: string; title: string; body: string };

export function dedupe(notes: Note[]): Note[] {
  const seen = new Set<string>();
  return notes.filter((n) => {
    const key = n.title.trim().toLowerCase() + '|' + n.body.slice(0, 64);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
