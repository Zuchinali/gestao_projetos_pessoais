// Roda antes da primeira pintura (a CSP não deixa pôr isto direto no HTML), para a tela não piscar no tema errado.
// Sem escolha guardada, vale o tema do sistema. O botão fica em src/ui.tsx (ThemeToggle).
{
  const light = matchMedia('(prefers-color-scheme: light)')
  const apply = () => {
    let escolhido = null
    try {
      escolhido = localStorage.getItem('tema')
    } catch {
      // armazenamento bloqueado: vale o tema do sistema
    }
    document.documentElement.dataset.theme = escolhido ?? (light.matches ? 'light' : 'dark')
  }
  // A barra do navegador (e a do app instalado) na cor de fundo do tema em uso, troque quem trocar o data-theme: o
  // apply daqui ou o botão. As duas cores são o --bg de src/styles.css, escritas aqui porque este script roda antes de
  // o CSS chegar (test/icones.test.ts confere que continuam iguais).
  const BG = { light: '#f4f2ea', dark: '#101210' }
  new MutationObserver(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BG[document.documentElement.dataset.theme] ?? BG.dark)
  }).observe(document.documentElement, { attributeFilter: ['data-theme'] })
  apply()
  light.addEventListener('change', apply)
  addEventListener('storage', apply) // trocou em outra aba
}
