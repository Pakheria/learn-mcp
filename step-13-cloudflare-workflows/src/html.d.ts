// Wrangler's Text rule imports .html files as a string module. TypeScript does
// not know that rule, so declare the shape here.
declare module "*.html" {
  const html: string;
  export default html;
}
