# Operação

Guia curto para manter o SkillUp Dev no ar: ambientes, backups e o que fazer quando algo dá errado.

## Ambientes

| | Produção | Staging |
|---|---|---|
| Endereço | https://skillupdev.onrender.com | https://skillupdev-staging.onrender.com |
| Publica a partir de | branch `main` | branch `staging` |
| Banco | Neon, banco de produção | Neon, **outro** banco, vazio |
| Buscadores | indexam | `ROBOTS_NOINDEX=true` (não indexam) |
| IA | chave da OpenAI | opcional (sem chave usa a heurística) |

A configuração dos dois está em [`render.yaml`](../render.yaml). Os segredos (`sync: false`) são preenchidos no painel do Render, nunca no arquivo.

### Criar o staging (uma vez)

1. **Banco**: no Neon, crie um banco novo (ou um projeto novo) para o staging e copie a connection string com `?sslmode=require`. Não use um *branch* do banco de produção: ele copia os dados das pessoas.
2. **Branch**: `git checkout -b staging && git push -u origin staging`.
3. **Render**: *New → Blueprint*, escolha o repositório e confira a lista antes de aplicar. Se o Render quiser criar um serviço `skillupdev` novo em vez de usar o atual, aplique só o staging (ou crie o serviço `skillupdev-staging` à mão com os valores do `render.yaml`). Confira também a região: o staging pode ficar na mesma do serviço atual.
4. Preencha os segredos do staging: `DATABASE_URL` (o banco do passo 1), `ADMIN_EMAIL` e `ADMIN_PASSWORD` (12+ caracteres). Na primeira subida o servidor cria as tabelas, os 30 desafios e as badges iniciais.

### Fluxo de uma mudança

1. Commit na `main` local → `git push origin main:staging` (ou merge na `staging`).
2. Testar em https://skillupdev-staging.onrender.com.
3. Deu certo: `git push origin main`. A produção publica sozinha (Auto-Deploy).

As migrações rodam sozinhas na subida. Por isso, migração nova passa primeiro pelo staging. Nunca rode o servidor local apontando para o banco de produção: as migrações seriam aplicadas lá antes do deploy (foi o que derrubou o site em 15/10).

## Backups

O backup é um arquivo JSON com todas as tabelas e a lista de migrações. Ele é **conferido** sempre: o script restaura o arquivo num banco em memória e compara tudo, tabela a tabela. Backup que não passa na conferência termina com erro.

O arquivo tem dados pessoais e hashes de senha. Sem `BACKUP_PASSPHRASE` ele sai em texto, em `backend/data/backups/` (fora do git). Com ela, sai cifrado (AES-256-GCM) e só abre com a mesma senha. **Guarde a senha num gerenciador de senhas**: sem ela, um backup cifrado não pode ser restaurado.

### Backup automático (GitHub Actions)

O workflow [`backup.yml`](../.github/workflows/backup.yml) roda toda segunda às 6h (Brasília) e também pelo botão *Run workflow*. O arquivo, sempre cifrado, fica 30 dias como artefato da execução. Se a execução falhar, o GitHub avisa por e-mail.

Para ligar, em *Settings → Secrets and variables → Actions* do repositório:

- `BACKUP_DATABASE_URL`: connection string do banco de produção no Neon.
- `BACKUP_PASSPHRASE`: senha longa e aleatória (32+ caracteres, gerada pelo gerenciador de senhas). O repositório é público, então o artefato pode ser baixado por qualquer pessoa logada no GitHub: a proteção é a senha.

Sem os dois segredos, o workflow avisa e termina sem fazer nada.

### Backup manual

```sh
# do banco de DATABASE_URL (o backend/.env, ou defina na hora)
npm run db:backup

# cifrado
BACKUP_PASSPHRASE='...' npm run db:backup

# do PGlite local: pare o servidor antes
DATABASE_URL= npm run db:backup -- --local
```

Faça um backup manual antes de qualquer deploy com migração nova.

### Restaurar

```sh
# num banco vazio (por exemplo, um banco novo no Neon)
DATABASE_URL='postgres://...' npm run db:restore -- arquivo.json

# substituindo tudo o que há no banco: exige repetir o host do DATABASE_URL
DATABASE_URL='postgres://...' npm run db:restore -- arquivo.json --substituir --confirmar ep-xxxx.neon.tech
```

Com backup cifrado, defina também `BACKUP_PASSPHRASE`. A restauração:

1. confere o arquivo num banco em memória antes de tocar no destino;
2. exige que o destino esteja vazio (aplica as migrações do backup) ou tenha exatamente as mesmas migrações do backup;
3. grava tudo numa transação única: se algo falhar, o destino fica como estava;
4. lê o destino de novo e compara com o arquivo.

Depois, **reinicie o serviço** no Render (*Manual Deploy → Restart*): desafios e badges ficam em memória.

Se o backup for de uma versão anterior do código (menos migrações), restaure num banco vazio: o script aplica só as migrações do backup, e o servidor aplica as que faltam na próxima subida.

### Teste de restauração

- A cada execução: a conferência em memória (automática no `db:backup` e no workflow).
- Nos testes (`npm test`): `backend/test/backup.test.js` cobre backup → restauração → conferência, falha no meio da gravação, migrações diferentes e cifragem.
- A cada 3 meses, sugerido: baixar o último artefato do workflow, restaurar no banco do staging (`--substituir`) e abrir o site. Isso testa a senha guardada e o caminho completo. Depois, restaure o staging para vazio ou recrie o banco, para não deixar dados reais ali.

O Neon também guarda um histórico curto do banco (restauração para um momento recente, pelo painel). Ele ajuda em erro recente, mas não substitui o backup: some com o projeto.

## Quando algo dá errado

| Sintoma | Onde olhar | O que fazer |
|---|---|---|
| Site fora do ar | `/api/health`, logs do Render | `database: "erro"`: conferir o Neon. Falha na subida: o log diz qual variável ou migração. |
| Alerta no canal | mensagem traz o `requestId` | Procurar o `requestId` nos logs do Render. |
| Deploy quebrou | Render → *Events* | *Rollback* para o deploy anterior. Se uma migração já rodou, o código antigo pode não funcionar com o banco novo: corrigir para frente. |
| Dados apagados ou errados | — | Restauração do Neon (erro de minutos/horas) ou `npm run db:restore` com o último backup. |

## Hospedagem

O plano `free` do Render hiberna o serviço depois de 15 minutos sem acesso (a primeira visita depois disso leva cerca de um minuto). Para ficar sempre ligado, mude `plan: free` para `starter` no serviço de produção (pago). O staging pode continuar no `free`.
