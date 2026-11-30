# CRM de Cobrança Acadêmica

Importa o extrato de itens (`extratos_itens_*.xlsx`), monta uma fila de atendimento por polo, mostra os débitos de cada matrícula e registra o andamento da cobrança.

## Rodar

Requer Node ≥ 22.13 (usa `node:sqlite`).

```bash
npm install
npm run demo     # banco de demonstração com dados 100% fictícios + contas de teste
npm start        # http://localhost:3000
npm test
```

Contas da demo (senha `demo1234`): `admin`, `coord.aurora`, `atend.aurora`, `atend.duplo`. A tela de login lista essas contas apenas em bancos criados por `npm run demo`.

Produção: não rode `npm run demo` (ele recria o banco). Crie usuários com
`CRM_SENHA='...' npm run user:add -- login "Nome" admin|coordenador|atendente "polo-id,polo-id"` e use `CRM_SECURE_COOKIE=1` atrás de HTTPS. Variáveis: `PORT`, `CRM_DB` (padrão `data/crm.db`).

## Regras de negócio

**Ordem da fila** (SQL e `compararFila` em `src/lib/util.js`, cobertas por testes):
1. Situação da Matrícula: Ativa → Pré-confirmada → Formando → Concluída → Não concluída.
2. Ciclo Matrícula, ano mais recente primeiro; no mesmo ano, 2º semestre antes do 1º (`20262 → 20261 → 20252 → 20251`).
3. Desempate: maior saldo vencido, depois nome.

Situação em branco ou fora da lista (ex.: `Cancelada`, que existe na planilha) vai ao fim da fila, sinalizada para revisão. Ciclo ausente ou inválido fica no fim do grupo da sua situação. O valor original do ciclo é preservado e exibido.

**Saldo em aberto** = soma dos lançamentos `Pendente` e `Em aberta` (e resíduo de `Recebida a Menor`). A coluna `Devedor` é ignorada: na planilha analisada vale "Não" em todas as linhas. **Vencido** = em aberto com vencimento anterior a hoje. A fila abre filtrada em "com débito vencido"; o filtro *Saldo* libera as demais.

**Importação:** prévia com abas, cabeçalhos e mapeamento editável (Situação da Matrícula e Ciclo Matrícula destacados; faltou campo obrigatório = importação bloqueada).
- Chaves estáveis: matrícula = `Matrícula Id Consultada`; débito = `matrícula | ID Lançamento`.
- Reimportar atualiza dados e débitos e **nunca** apaga atendimentos, status, responsável ou retorno.
- Para revisão: situação/ciclo/polo divergentes entre linhas, lançamento duplicado com valores diferentes, lançamento sem ID, ID repetido em outra matrícula, polo em branco. Duplicatas idênticas são fundidas.
- Mudança de situação/ciclo e quitação/reabertura geram evento na linha do tempo. Matrícula que sumiu da planilha é marcada, não apagada.
- Mesmo CPF com matrículas diferentes permanece em registros separados.

**Acompanhamento:** status da cobrança em campo próprio (A cobrar, Em contato, Retorno agendado, Em negociação, Quitado). Atendimento registra responsável, data, canal, resultado, observação e retorno. A tela *Retornos* lista vencidos e os de hoje, na mesma ordem da fila.

**Acesso:** perfis `admin` (todos os polos, importação), `coordenador` e `atendente` (apenas os polos atribuídos). O filtro por polo é aplicado no servidor em toda consulta; matrícula de outro polo responde 404. Atendente vê CPF mascarado. Sessão por cookie HttpOnly/SameSite, senhas com scrypt, cabeçalho anti-CSRF, CSP restritiva e limite de tentativas de login.

## Privacidade

A planilha real contém CPF e e-mail. `*.xlsx` está no `.gitignore`; a demo usa dados gerados (`npm run demo:xlsx` gera uma planilha fictícia com o mesmo layout de 40 colunas).

## Limites conhecidos

- Importação roda de forma síncrona (≈0,4 s para 35 mil linhas) e bloqueia o servidor nesse intervalo.
- Gestão de usuários é por linha de comando (`user:add`), sem tela.
- Sessões e tentativas de login em memória/banco local: uma instância só.
