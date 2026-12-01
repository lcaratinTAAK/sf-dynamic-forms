import { useState } from 'react';
import { CONTEXTO_DO_CANAL, emailValido } from '../../../server/contract.js';

/**
 * O que o Magic Link manda em todo envio, FORA do layout do formulário: o
 * e-mail do analista que abriu a solicitação e a SK session do atendimento.
 *
 * Não são perguntas do formulário, então não aparecem nas seções. A definição
 * só diz em que campo gravar cada um (`formDefinition.analystEmailFieldApiName`
 * / `skSessionFieldApiName`). Aqui quem testa faz o papel do canal: digita os
 * dois valores e o envio os grava nesses campos, como o cliente vai ter que
 * fazer.
 *
 * Começa fechado: um envio do canal online não tem nada disso. Vazio não vai
 * no envio (fora de um atendimento não existe SK session).
 */
export default function ContextoDoCanal({ formDefinition, valor, onChange }) {
  const preenchido = (chave) => String(valor?.[chave] ?? '').trim() !== '';
  const preenchidos = CONTEXTO_DO_CANAL.filter(({ chave }) => preenchido(chave));
  const [aberto, setAberto] = useState(preenchidos.length > 0);

  return (
    <div className={`canal${aberto ? ' is-open' : ''}`}>
      <div className="canal-topo">
        <span className="demo-fill-label">Magic Link</span>
        <button
          type="button"
          className="btn ghost small"
          aria-expanded={aberto}
          onClick={() => setAberto((a) => !a)}
        >
          {aberto ? 'Fechar' : 'Informar e-mail do analista e SK session'}
        </button>
        {!aberto && preenchidos.length > 0 && (
          <span className="canal-resumo">{preenchidos.map((c) => c.label).join(' · ')} preenchido</span>
        )}
        {aberto && preenchidos.length > 0 && (
          <button
            type="button"
            className="btn ghost small"
            onClick={() => onChange({ analystEmail: '', skSession: '' })}
          >
            Limpar
          </button>
        )}
      </div>

      {aberto && (
        <>
          <p className="help">
            O Magic Link manda estes dois valores em todo envio, fora do formulário. A definição diz em
            que campo gravar cada um; aqui você faz o papel do canal.
          </p>
          <div className="canal-campos">
            {CONTEXTO_DO_CANAL.map(({ chave, campo, coluna, label }) => {
              const destino = formDefinition?.[campo] ?? null;
              const texto = valor?.[chave] ?? '';
              const emailRuim = chave === 'analystEmail' && texto.trim() !== '' && !emailValido(texto);
              const id = `canal-${chave}`;
              return (
                <div className={`field${emailRuim ? ' is-invalid' : ''}`} key={chave}>
                  <label htmlFor={id}>
                    {label}
                    {destino ? (
                      <span className="ruled" title={`${coluna} da definição`}>
                        → {destino}
                      </span>
                    ) : (
                      <span className="ruled ruled-off">sem campo de destino</span>
                    )}
                  </label>
                  <input
                    id={id}
                    type={chave === 'analystEmail' ? 'email' : 'text'}
                    maxLength={255}
                    autoComplete="off"
                    placeholder={chave === 'analystEmail' ? 'analista@exemplo.com' : 'id da sessão do atendimento'}
                    value={texto}
                    onChange={(e) => onChange({ ...valor, [chave]: e.target.value })}
                  />
                  {!destino && (
                    <span className="help">
                      O formulário está com <code>{coluna}</code> vazio, então este valor não vai no envio.
                    </span>
                  )}
                  {emailRuim && (
                    <span className="erro-validacao">
                      Vai no envio, mas não parece um e-mail: o Salesforce não copia para o Caso.
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
