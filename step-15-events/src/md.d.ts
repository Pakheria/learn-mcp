// Wrangler's Text rule imports .md files as a string module. TypeScript does
// not know that rule, so declare the shape here.
declare module "*.md" {
  const markdown: string;
  export default markdown;
}
