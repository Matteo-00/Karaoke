/** Import di file come testo (Vite: `import x from './file?raw'`) */
declare module '*?raw' {
  const content: string
  export default content
}
