// A store with 35 shifts/day can hit the Supabase cap even after pruning.
// Always read all pages, including the final short (or empty) page.
export async function rosterPages<T>(read: (from: number, to: number) => PromiseLike<{
  data: T[] | null; error: { message: string } | null;
}>) {
  const rows: T[] = [];
  const size = 500;
  for (let start = 0; ; start += size) {
    const { data, error } = await read(start, start + size - 1);
    if (error || !data) throw new Error(error?.message ?? 'Could not load roster.');
    rows.push(...data);
    if (data.length < size) return rows;
  }
}
