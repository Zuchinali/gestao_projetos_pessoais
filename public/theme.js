// Roda antes da primeira pintura (a CSP não deixa pôr isto direto no HTML), para a tela não piscar no tema errado.
// Sem escolha guardada, vale o tema do sistema. O botão fica em src/ui.tsx (ThemeToggle).
{
  const light = matchMedia('(prefers-color-scheme: light)')
  const apply = () => {
    document.documentElement.dataset.theme = localStorage.getItem('tema') ?? (light.matches ? 'light' : 'dark')
  }
  apply()
  light.addEventListener('change', apply)
  addEventListener('storage', apply) // trocou em outra aba
}
