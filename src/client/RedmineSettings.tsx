import { useEffect, useRef, useState } from "react";
import { LoaderCircle, PlugZap, X } from "lucide-react";
import { useWorklogData } from "./WorklogDataProvider";
import type { ConnectionStatus } from "./data-access";
import type { ProviderId } from "../shared/submissions";

export function RedmineSettings({
  onClose,
  initialStatus = null,
  onStatusChange,
  switchBlockedReason = null,
  hasUnsavedCatalog = false,
}: {
  onClose(): void;
  initialStatus?: ConnectionStatus | null;
  onStatusChange?(status: ConnectionStatus): void;
  switchBlockedReason?: string | null;
  hasUnsavedCatalog?: boolean;
}) {
  const data = useWorklogData();
  const [status, setStatus] = useState<ConnectionStatus | null>(initialStatus);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  useEffect(() => {
    const controller = new AbortController();
    data.readConnectionStatus(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          setStatus(loaded);
          onStatusChangeRef.current?.(loaded);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(
            "Não foi possível consultar a configuração local. Confira se o servidor foi reiniciado após a atualização.",
          );
      });
    return () => controller.abort();
  }, [data]);
  async function check() {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await data.checkConnection();
      setMessage(
        data.mode === "demo"
          ? "Simulação isolada disponível. Nenhuma conexão externa foi feita."
          : "Acesso à API confirmado. Você já pode consultar tarefas; nenhuma hora foi enviada.",
      );
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Falha ao testar acesso.",
      );
    } finally {
      setBusy(false);
    }
  }
  const providerId = status?.provider ?? "redmine";
  const providerLabel = status?.providerLabel ?? (providerId === "businessmap" ? "Businessmap" : "Redmine");
  const isBusinessmap = providerId === "businessmap";
  const effectiveBlockReason =
    switchBlockedReason ||
    (hasUnsavedCatalog
      ? "Salve ou descarte as alterações no catálogo de atividades antes de trocar de provedor."
      : null);
  async function selectProvider(nextProvider: ProviderId) {
    if (
      data.mode !== "local" ||
      !data.switchProvider ||
      busy ||
      nextProvider === providerId ||
      effectiveBlockReason
    )
      return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const updated = await data.switchProvider(nextProvider);
      setStatus(updated);
      onStatusChangeRef.current?.(updated);
      setMessage(
        `Provedor ativo alterado para ${updated.providerLabel ?? (nextProvider === "businessmap" ? "Businessmap" : "Redmine")}.`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Não foi possível trocar o provedor.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-panel" aria-labelledby="settings-title">
      <div className="settings-heading">
        <h2 id="settings-title">Acesso ao {providerLabel}</h2>
        <button
          className="icon-button"
          aria-label="Fechar configurações"
          onClick={onClose}
          disabled={busy}
        >
          <X size={18} />
        </button>
      </div>
      {data.mode === "demo" ? <p>Simulação isolada, sem endereço, chave ou conexão com o Redmine.</p> : <>
      {status?.availableProviders?.length ? (
        <fieldset className="provider-selector">
          <legend>Provedor ativo</legend>
          <div className="provider-options" role="radiogroup" aria-label="Provedor ativo">
            {status.availableProviders.map((option) => {
              const isActive = option.id === providerId;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  className={isActive ? "provider-option is-active" : "provider-option"}
                  disabled={busy || Boolean(effectiveBlockReason) || !data.switchProvider}
                  onClick={() => void selectProvider(option.id)}
                >
                  <span className="provider-option-label">{option.label}</span>
                  <small
                    className={
                      option.configured
                        ? "provider-option-status"
                        : "provider-option-status is-incomplete"
                    }
                  >
                    {option.configured
                      ? "Configurado no .env"
                      : "Configuração incompleta no .env"}
                  </small>
                </button>
              );
            })}
          </div>
          {effectiveBlockReason && (
            <p className="provider-block-notice" role="status">
              {effectiveBlockReason}
            </p>
          )}
        </fieldset>
      ) : null}
      <p>
        Conexão para consultar {isBusinessmap ? "cards" : "tarefas"} e enviar horas após revisão e
        confirmação. Salvar rascunhos continua independente do {providerLabel}.
      </p>
      <p className="connection-status">
        {status
          ? status.configured
            ? `Provedor ${providerLabel} · endereço configurado · ${status.hasApiKey ? "chave de API configurada" : "sem chave de API"}`
            : `Provedor ${providerLabel} · acesso ainda não configurado`
          : "Conferindo configuração…"}
      </p>
      {status?.capabilities?.remoteDeletion === false && (
        <p className="settings-note" role="status">
          A exclusão remota de lançamentos apropriados está desabilitada para {providerLabel} nesta versão. Recibos existentes permanecem protegidos.
        </p>
      )}
      {status?.certificateException && (
        <p className="certificate-warning" role="status">
          Exceção de certificado ativa para este {providerLabel}. A conexão permanece
          criptografada, mas a identidade do servidor não é validada pelo
          certificado.
        </p>
      )}
      <ol>
        <li>
          {status?.configured ? (
            <>
              Abra o arquivo <code>.env</code> existente na pasta da aplicação e
              preserve o endereço já configurado.
            </>
          ) : (
            <>
              Se ainda não existir <code>.env</code>, copie{" "}
              <code>.env.example</code> para esse nome na pasta da aplicação.
            </>
          )}
        </li>
        <li>
          {isBusinessmap ? (
            <>
              Mantenha <code>WORKLOG_PROVIDER=businessmap</code>, preencha{" "}
              <code>BUSINESSMAP_URL</code> com o endereço HTTPS da sua conta e
              preencha <code>BUSINESSMAP_API_KEY</code> com sua chave da API v2.
            </>
          ) : (
            <>
              Preencha <code>REDMINE_URL</code> com o endereço HTTPS. Se necessário,
              obtenha sua chave em Minha conta no Redmine e preencha{" "}
              <code>REDMINE_API_KEY</code>. Para usar o Businessmap, defina{" "}
              <code>WORKLOG_PROVIDER=businessmap</code>.
            </>
          )}
        </li>
        <li>
          Salve seus rascunhos, reinicie a aplicação e use o teste abaixo.
        </li>
      </ol>
      <p className="settings-note">
        A configuração fica somente neste computador. Não cole senhas ou chaves
        no chat. O login do navegador não conecta automaticamente a aplicação. A
        validação de certificado é o padrão. Em um servidor conhecido com
        certificado inválido, a exceção é configurada localmente e indicada
        acima quando ativa.
      </p>
      </>}
      <button
        className="button secondary"
        onClick={check}
        disabled={busy || !status}
      >
        <>
          {busy ? (
            <LoaderCircle className="spin" size={16} />
          ) : (
            <PlugZap size={16} />
          )}
        </>
        {busy ? "Testando acesso…" : data.mode === "demo" ? "Conferir simulação" : "Testar acesso à API"}
      </button>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="connection-success" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
