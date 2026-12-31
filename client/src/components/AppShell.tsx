import { Album, Camera, Layers, ListChecks, Lock, Search, ShieldCheck, Sparkles } from "lucide-react";
import { Link, useLocation } from "wouter";
import type { ReactNode } from "react";
import { useCollection } from "../contexts/CollectionContext";
import type { MarketPreference } from "../lib/card-types";
import { HAS_AUTH_GATE, lockSession } from "./AuthGate";

const links = [
  { href: "/", label: "Meu fichário", icon: Album },
  { href: "/colecoes", label: "Álbum & Coleções", icon: Layers },
  { href: "/buscar", label: "Buscar cartas", icon: Search },
  { href: "/scanner", label: "Scanner", icon: Camera },
  { href: "/melhorias", label: "Melhorias", icon: ListChecks },
];

export default function AppShell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { marketPref, setMarketPref } = useCollection();

  return (
    <div className="app-frame">
      <header className="topbar">
        <Link href="/" className="brand-lockup" aria-label="PokéFichário Pro — início">
          <span className="brand-mark">
            <LayersMark />
          </span>
          <span className="brand-copy">
            <strong>PokéFichário Pro</strong>
            <small>FICHÁRIO & SCANNER</small>
          </span>
        </Link>
        <nav className="desktop-nav" aria-label="Navegação principal">
          {links.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} className={`nav-link ${location === href ? "is-active" : ""}`}>
              <Icon size={17} strokeWidth={2.1} />
              {label}
            </Link>
          ))}
        </nav>
        <div className="topbar-right">
          <label className="market-switch" title="Fonte principal de cotação">
            <span>Fonte:</span>
            <select
              aria-label="Fonte principal de cotação"
              value={marketPref}
              onChange={(e) => setMarketPref(e.target.value as MarketPreference)}
            >
              <option value="cardmarket">Cardmarket (€)</option>
              <option value="tcgplayer">TCGplayer (US$)</option>
            </select>
          </label>
          <span className="local-save">
            <ShieldCheck size={15} /> Local 100% privado
          </span>
          {HAS_AUTH_GATE && (
            <button type="button" className="lock-button" onClick={lockSession} title="Bloquear acesso">
              <Lock size={14} /> Bloquear
            </button>
          )}
        </div>
      </header>

      <main className="page-main">{children}</main>

      <footer className="app-footer">
        <span>
          <Sparkles size={14} /> Fontes: TCGdex · OPTCG · Scryfall · Lorcast · AwesomeAPI
        </span>
        <span className="footer-note">
          Cotações internacionais convertidas para BRL; 100% estático e privado no navegador.
        </span>
      </footer>

      <nav className="mobile-nav" aria-label="Navegação móvel">
        {links.map(({ href, label, icon: Icon }) => (
          <Link key={href} href={href} className={`mobile-nav-link ${location === href ? "is-active" : ""}`}>
            <Icon size={20} strokeWidth={2.1} />
            <span>{label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}

function LayersMark() {
  return (
    <span className="layers-mark-inner" aria-hidden="true">
      <span className="layer-back" />
      <span className="layer-front">
        <Sparkles size={17} fill="currentColor" />
      </span>
    </span>
  );
}
