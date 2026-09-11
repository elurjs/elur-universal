export async function load() {
    await new Promise((r) => setTimeout(r, 900));
    return { at: new Date().toISOString() };
}
