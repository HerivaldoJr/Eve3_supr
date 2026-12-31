import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  Coins,
  Database,
  ListChecks,
  ScanLine,
  ShieldCheck,
  Zap,
} from "lucide-react";
import AppShell from "../components/AppShell";

const findings = [
  {
    icon: Database,
    title: "Coleção sem mistura de estados",
    before: "Cópias NM e LP da mesma carta podiam ser unidas na mesma entrada ao salvar.",
    after: "Estado e estante fazem parte da chave canônica. Mover uma carta atualiza a identidade e reúne somente cópias compatíveis.",
  },
  {
    icon: ShieldCheck,
    title: "Backups idempotentes e atômicos",
    before: "Reimportar o mesmo backup somava novamente as quantidades; registros inválidos podiam ser ignorados parcialmente.",
    after: "Reimportar o mesmo backup preserva a quantidade exata. Qualquer registro inválido rejeita o arquivo inteiro sem perda parcial.",
  },
  {
    icon: Coins,
    title: "Preço estrito por variante e câmbio honesto",
    before: "Quando faltava preço de uma variante, podia haver fallback entre normal/holo ou uso de taxa fixa de reserva.",
    after: "Normal, holo e reverse consultam exclusivamente sua própria variante. Sem câmbio vivo ou em cache válido, exibe a moeda original sem inventar taxa.",
  },
  {
    icon: ScanLine,
    title: "Scanner blindado + 23.372 cartas em IndexedDB",
    before: "Trocar de câmera ou sair da tela com permissão pendente exigia cancelamento manual da trilha de vídeo.",
    after: "Trava contra capturas simultâneas, encerramento garantido de MediaStream, Modo Turbo Offline (< 50 ms) e opção rápida ou com revisão de estado.",
  },
  {
    icon: BookOpen,
    title: "Álbum 3×3 sem falsos positivos alfanuméricos",
    before: "A normalização numérica pura podia tratar sufixos e prefixos (TG05, 005, 054a) como equivalentes.",
    after: "O álbum verifica o ID canônico exato da carta e preserva prefixos/sufixos alfanuméricos em todas as coleções e folhas 3×3.",
  },
  {
    icon: Zap,
    title: "Salvamento confirmado, sync entre abas e 100% soberano",
    before: "Confirmações ocorriam antes de validar a gravação em disco ou sincronizar outras abas abertas.",
    after: "Grava antes de confirmar, sincroniza abas via evento storage, preserva cópia de recuperação se corrompido e roda 100% estático sem dependências externas.",
  },
];

export default function ImprovementsPage() {
  return (
    <AppShell>
      <div className="page-heading">
        <div>
          <span className="eyebrow">
            <ListChecks size={14} /> AUDITORIA & FUSÃO SOBERANA v2.1
          </span>
          <h1>Mais confiança em cada carta.</h1>
          <p>
            Consolidação soberana: motor visual offline de 23.372 cartas + Álbum de Figurinhas 3×3 + blindagem completa
            de integridade, cotações, câmera e backups.
          </p>
        </div>
        <span className="audit-version">FUSÃO SOBERANA v2.1</span>
      </div>

      <div className="audit-summary">
        <ShieldCheck size={30} />
        <div>
          <h2>100% estático, offline-ready e livre de lock-in.</h2>
          <p>
            Mesma identidade visual, quatro catálogos TCG, índice visual binário local em IndexedDB, Service Worker PWA
            e armazenamento exclusivo no seu navegador — zero servidor obrigatório e zero telemetria externa.
          </p>
        </div>
        <Link href="/colecoes" className="button-secondary">
          Abrir Álbum 3×3 <ArrowUpRight size={16} />
        </Link>
      </div>

      <div className="audit-grid">
        {findings.map(({ icon: Icon, title, before, after }, i) => (
          <article className="audit-card" key={title}>
            <header>
              <span className="audit-icon">
                <Icon size={21} />
              </span>
              <span className="audit-number">0{i + 1}</span>
              <span className="audit-fixed">
                <CheckCircle2 size={13} /> Consolidado
              </span>
            </header>
            <h2>{title}</h2>
            <p className="audit-before">
              <strong>Antes</strong>
              {before}
            </p>
            <p className="audit-after">
              <strong>Na Fusão Soberana</strong>
              {after}
            </p>
          </article>
        ))}
      </div>

      <section className="audit-limits">
        <span className="eyebrow">
          <AlertTriangle size={15} /> TRANSPARÊNCIA DE MERCADO
        </span>
        <h2>Referência internacional não substitui avaliação física.</h2>
        <p>
          Cardmarket (€) e TCGplayer (US$) refletem mercados internacionais. Idioma PT-BR, centralização, conservação,
          graduação e liquidez local alteram o valor real de negociação. Por isso, o <strong>preço pedido</strong> na
          estante de Venda / Troca fica separado do valor de referência do catálogo.
        </p>
        <p>
          Quando a AwesomeAPI estiver temporariamente indisponível ou sem cache recente, as fichas exibem o valor na
          moeda original (EUR ou USD) — nunca uma cotação inventada.
        </p>
      </section>

      <section className="audit-limits">
        <span className="eyebrow">
          <ScanLine size={15} /> NO CELULAR (ANDROID & IPHONE)
        </span>
        <h2>Instale na tela inicial e escaneie com ou sem internet.</h2>
        <p>
          <strong>Android (Chrome):</strong> toque no menu <code>⋮</code> e escolha “Instalar aplicativo” ou “Adicionar
          à tela inicial”.
        </p>
        <p>
          <strong>iPhone (Safari):</strong> toque em Compartilhar e escolha “Adicionar à Tela de Início”.
        </p>
        <p>
          <strong>Índice Turbo Offline:</strong> na primeira abertura do Scanner, as 23.372 assinaturas visuais Pokémon
          ficam salvas em <code>IndexedDB</code> (selo <em>Offline OK</em>) para reconhecimento instantâneo. Exporte um
          Backup JSON periodicamente para guardar uma cópia fora do aparelho.
        </p>
      </section>

      <div className="audit-try">
        <div>
          <h2>Pronto para testar no seu fichário.</h2>
          <p>Escaneie uma carta física, cole figurinhas no Álbum 3×3 ou busque nos 4 catálogos.</p>
        </div>
        <Link href="/scanner" className="button-primary">
          Abrir Scanner Turbo <ArrowUpRight size={16} />
        </Link>
      </div>
    </AppShell>
  );
}
