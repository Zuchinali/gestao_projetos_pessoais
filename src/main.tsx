import { TriangleAlert } from 'lucide-react'
import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App.tsx'
import { registerSW } from './pwa.ts'
import { EmptyState } from './ui.tsx'

/** Um erro ao desenhar qualquer tela para aqui, em vez de deixar a página em branco. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: '' }
  static getDerivedStateFromError = (err: unknown) => ({ error: String(err) || 'Erro sem descrição' })
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="crash" role="alert">
        <EmptyState icon={<TriangleAlert size={24} />} title="Algo deu errado nesta tela.">
          <p>O que você digitou foi guardado.</p>
          <pre className="error-text">{this.state.error}</pre>
          <button type="button" className="btn btn-primary" onClick={() => location.reload()}>Recarregar</button>
        </EmptyState>
      </div>
    )
  }
}

if (import.meta.env.PROD) registerSW()

// Arquivo solto fora de um campo que o aceita (a visualização do doc, o fundo do painel, o quadro): o navegador abriria
// o arquivo no lugar do app. Os campos que aceitam tratam antes (os eventos do React rodam antes dos da janela).
for (const type of ['dragover', 'drop'] as const) {
  addEventListener(type, (e) => {
    if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'none' // o cursor mostra que ali não entra
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
