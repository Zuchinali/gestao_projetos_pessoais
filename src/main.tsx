import { TriangleAlert } from 'lucide-react'
import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App.tsx'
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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
