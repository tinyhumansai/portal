/** Markdown files are bundled as text (tsup's `text` loader; a Vite plugin under test). */
declare module "*.md" {
  const text: string;
  export default text;
}
