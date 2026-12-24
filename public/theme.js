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
  apply()
  light.addEventListener('change', apply)
  addEventListener('storage', apply) // trocou em outra aba
}
