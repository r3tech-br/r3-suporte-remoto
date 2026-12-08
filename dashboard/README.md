# R3 Suporte Remoto — painel

Aplicação web independente para administrar dispositivos vinculados ao R3 Suporte Remoto e substituir gradualmente o painel externo. O serviço e o banco usam container, rede e volume próprios. O painel não substitui os servidores de rendezvous e retransmissão usados para estabelecer sessões remotas.

## O que esta versão implementa

- Login do operador com senha bcrypt, cookie HttpOnly, expiração e limite de tentativas.
- Cadastro de usuários com perfis de administrador, técnico e consulta; ativação e desativação.
- Geração de convites com limite de usos e expiração; convites temporários de compartilhamento.
- Registro e listagem de dispositivos, busca, grupo, alteração de nome e status online em tempo real via Socket.IO.
- Heartbeat do cliente e resumo de disponibilidade.
- Chamados com prioridade, status, conversa, notas internas e anexos.
- Respostas autenticadas do cliente usando chave individual do dispositivo.
- Autorização Easy Access vinculada a um dispositivo, motivo e prazo de até 60 minutos.
- Dados de contato da conta, histórico de auditoria e recebimento restrito de logs de suporte.

## Compatibilidade do cliente

O servidor implementa as ações usadas por esta árvore de código para convites, registro, status em tempo real, Easy Access, dados de contato, chamados, conversas, anexos e envio de logs. O cliente foi ajustado para enviar a chave do dispositivo ao abrir um chamado. Os anexos enviados pelo cliente usam o formato HTDE antes do armazenamento. Para o app nativo, a API devolve os campos `is_customer`/`message`, `id`/`title` e links assinados de download com validade de 10 minutos; para o painel web, o servidor remove o invólucro ao entregar o arquivo ao operador.

A API mantém respostas compatíveis com o formato usado pelo cliente R3 nesta revisão. Antes de associar builds distribuídos, validar uma instalação limpa, atualização sobre a versão instalada e cada ação do painel em uma rede de homologação.

## Limites desta versão

Esta revisão ainda não reproduz todas as telas e funções do painel externo. Não inclui relatórios completos, regras de alerta, gravações, gerenciamento de integrações ou avatar verificado. A tela do navegador não inicia uma sessão remota sozinha; a conexão do computador continua usando o serviço de rede do cliente. Logs recebidos estão armazenados no banco, mas ainda não há uma tela de pesquisa/download desses logs.

Easy Access é implementado como um token curto por dispositivo. O token precisa ser usado pelo fluxo de autorização do cliente. O recurso não deve ser divulgado como acesso permanente ou como autenticação multifator.

## Executar em desenvolvimento

Requisitos: Docker Compose e Node 22 para validações locais.

1. Copie `.env.example` para `.env`.
2. Defina `POSTGRES_PASSWORD`, `SESSION_SECRET` aleatório com pelo menos 32 caracteres e `BOOTSTRAP_PASSWORD` com pelo menos 14 caracteres.
3. Execute `docker compose -f compose.yml up --build -d`.
4. Abra `http://127.0.0.1:3098`; `/healthz` indica disponibilidade do serviço e banco.

O container publica a porta somente em loopback. A exposição deve ocorrer por Nginx com TLS. Configure backups do volume PostgreSQL, retenção de logs e rotação de segredos antes de produção.

## Validação antes de produção

- `npm ci --omit=dev`
- `node --check src/server.js` e `node --check public/app.js`
- `docker compose -f compose.yml config`
- Em homologação: login, convites, vínculo de computador, status online/offline, edição de grupo, chamados, respostas, nota interna, anexos, Easy Access e reinicialização do container.
- Confirmar que cliente antigo e o build novo se comportam como esperado; versões antigas que não enviam chave do dispositivo não podem ser usadas para abrir chamados depois da exigência de autenticação.

A URL do cliente já está configurada para o domínio R3 nesta revisão, mas não deve ser distribuída até o painel estar implantado e todas essas verificações serem concluídas.
