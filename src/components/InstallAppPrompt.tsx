import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { X, Share, PlusSquare, Download } from 'lucide-react';
import { isNative } from '@/lib/native';

/**
 * Aviso "Instale o app" para quem abre o PONTZAP pelo navegador do celular.
 *
 *  - Android (Chrome/Edge/Samsung): um toque em "Instalar" abre o instalador
 *    do próprio navegador (evento beforeinstallprompt, guardado em main.tsx).
 *  - iPhone (Safari): a Apple não deixa instalar por botão; mostramos os
 *    2 passos (Compartilhar → Adicionar à Tela de Início).
 *
 * Não aparece: no app Android (APK), com o app já instalado (modo standalone),
 * no computador, nas páginas públicas do síndico/condomínio, ou se a pessoa
 * tocou em "Agora não" há menos de 3 dias.
 */

const DISMISS_KEY = 'pontzap-install-dismissed-at-v2';
const DISMISS_DAYS = 3;
const PUBLIC_PREFIXES = ['/portal/', '/ocorrencia/', '/responder/', '/parceiro/'];

type BIPEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
const isIOS = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
/** Navegador no iPhone: cada um tem o botão Compartilhar num lugar. */
const iosBrowser = (): 'safari' | 'chrome' | 'edge' | 'firefox' | 'other' => {
  const ua = navigator.userAgent;
  if (/CriOS/i.test(ua)) return 'chrome';
  if (/EdgiOS/i.test(ua)) return 'edge';
  if (/FxiOS/i.test(ua)) return 'firefox';
  if (/OPiOS|GSA\/|Instagram|FBAN|FBAV|Line\//i.test(ua)) return 'other';
  return 'safari';
};
const SHARE_WHERE: Record<ReturnType<typeof iosBrowser>, string> = {
  safari: '(embaixo, no meio da barra do Safari)',
  chrome: '(no Chrome: lá em cima, ao lado do endereço do site — ou no menu ⋯ embaixo, em "Compartilhar")',
  edge: '(no Edge: no menu ⋯ embaixo, em "Compartilhar")',
  firefox: '(no Firefox: no menu ☰ embaixo, em "Compartilhar")',
  other: '(se não achar, abra este site no Safari)',
};

const isMobile = () => isIOS() || /android|mobile/i.test(navigator.userAgent);

const recentlyDismissed = () => {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return at > 0 && Date.now() - at < DISMISS_DAYS * 86400000;
  } catch {
    return false;
  }
};

export function InstallAppPrompt() {
  const location = useLocation();
  const [deferred, setDeferred] = useState<BIPEvent | null>(() => (window as any).__pontzapInstallEvent || null);
  const [hidden, setHidden] = useState(true);
  const [installing, setInstalling] = useState(false);
  const ios = isIOS();
  const browser = ios ? iosBrowser() : 'safari';

  useEffect(() => {
    const onReady = () => setDeferred((window as any).__pontzapInstallEvent || null);
    const onInstalled = () => setHidden(true);
    window.addEventListener('pontzap-install-ready', onReady);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('pontzap-install-ready', onReady);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    if (isNative || isStandalone() || !isMobile() || recentlyDismissed()) { setHidden(true); return; }
    if (PUBLIC_PREFIXES.some((p) => location.pathname.startsWith(p))) { setHidden(true); return; }
    // Android só mostra quando o navegador libera a instalação; iPhone sempre.
    setHidden(!(ios || deferred));
  }, [location.pathname, deferred, ios]);

  if (hidden) return null;

  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* ignore */ }
    setHidden(true);
  };

  const install = async () => {
    if (!deferred) return;
    setInstalling(true);
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      (window as any).__pontzapInstallEvent = null;
      setDeferred(null);
      if (choice.outcome !== 'accepted') dismiss();
      else setHidden(true);
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="fixed inset-x-0 bottom-0 z-[60] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] animate-in slide-in-from-bottom duration-300">
      <div className="mx-auto max-w-md rounded-2xl border border-border bg-card shadow-2xl p-4">
        <div className="flex items-start gap-3">
          <img src="/pwa-icon-192.png" alt="" className="h-14 w-14 rounded-2xl shadow-md shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold leading-tight">Instale o app PONTZAP</p>
            <p className="text-sm text-muted-foreground mt-0.5">
              Fica na tela do celular como um aplicativo: abre mais rápido e em tela cheia.
            </p>
          </div>
          <button type="button" onClick={dismiss} aria-label="Fechar" className="text-muted-foreground p-1 -m-1">
            <X className="h-5 w-5" />
          </button>
        </div>

        {ios ? (
          <ol className="mt-3 space-y-2 text-sm">
            <li className="flex items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary text-xs font-bold">1</span>
              <span>Toque em <Share className="h-4 w-4 text-primary inline align-text-bottom" /> <strong>Compartilhar</strong> {SHARE_WHERE[browser]}</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary text-xs font-bold">2</span>
              <span>Escolha <PlusSquare className="h-4 w-4 text-primary inline align-text-bottom" /> <strong>Adicionar à Tela de Início</strong></span>
            </li>
            <li className="pt-1">
              <Button variant="outline" className="w-full" onClick={dismiss}>Entendi</Button>
            </li>
          </ol>
        ) : (
          <div className="mt-3 flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={dismiss}>Agora não</Button>
            <Button className="flex-1" onClick={install} disabled={installing}>
              <Download className="h-4 w-4 mr-2" />Instalar
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
