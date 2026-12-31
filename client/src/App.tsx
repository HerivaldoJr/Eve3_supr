import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Route, Router as WouterRouter, Switch } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import AuthGate from "./components/AuthGate";
import ErrorBoundary from "./components/ErrorBoundary";
import { CollectionProvider } from "./contexts/CollectionContext";
import { ThemeProvider } from "./contexts/ThemeContext";
import Home from "./pages/Home";
import ImprovementsPage from "./pages/Improvements";
import SearchPage from "./pages/Search";
import ScannerPage from "./pages/Scanner";
import SetsPage from "./pages/Sets";

const USE_HASH_ROUTER =
  typeof window !== "undefined" &&
  (window.location.hostname.endsWith("github.io") || window.location.protocol === "file:");

export function AppRoutes({ hook }: { hook?: typeof useHashLocation }) {
  const activeHook = hook ?? (USE_HASH_ROUTER ? useHashLocation : undefined);
  return (
    <WouterRouter hook={activeHook}>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/colecoes" component={SetsPage} />
        <Route path="/buscar" component={SearchPage} />
        <Route path="/scanner" component={ScannerPage} />
        <Route path="/melhorias" component={ImprovementsPage} />
        <Route>{() => <Home />}</Route>
      </Switch>
    </WouterRouter>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="dark">
        <TooltipProvider>
          <AuthGate>
            <CollectionProvider>
              <Toaster />
              <AppRoutes />
            </CollectionProvider>
          </AuthGate>
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
