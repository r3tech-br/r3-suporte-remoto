# R3 Suporte Remoto — painel próprio

Aplicação web/API isolada para começar a substituir o serviço de painel externo. Esta primeira etapa cria o núcleo de autenticação, convites de dispositivos, cadastro/listagem de dispositivos e abertura/listagem de chamados pelo cliente.

## Estado

- Interface web R3 com login, visão geral, dispositivos, convites e chamados.
- API de autenticação com cookie HttpOnly, senha armazenada com bcrypt e limite de tentativas de login.
- Banco PostgreSQL próprio em container e volume separados.
- Compatibilidade inicial com `validateInvite`, `registerDevice`, `submitTicket`, `getBranding` e `getMyTickets`.
- As demais ações do protocolo do cliente, Socket.IO, Easy Access, mensagens/anexos de chamados, relatórios, alertas, gravação, equipes e integrações ainda precisam ser implementadas antes de substituir o painel atual.
- O endereço de produção não deve ser ligado ao cliente R3 até completar e validar os fluxos compatíveis.

## Executar localmente

1. Copie `.env.example` para `.env`.
2. Defina uma senha forte em `POSTGRES_PASSWORD`, um segredo aleatório de no mínimo 32 caracteres em `SESSION_SECRET` e a senha inicial em `BOOTSTRAP_PASSWORD` (mínimo de 14 caracteres).
3. Inicie com `docker compose -f compose.yml up --build -d`.
4. A interface será servida em `http://127.0.0.1:3098`; o endpoint de saúde é `/healthz`.

Não exponha o container diretamente à internet. O acesso público deve passar pelo Nginx com TLS. Antes da produção, configure backup do volume PostgreSQL, política de retenção, logs e rotação de segredos.

## Próximas etapas

1. Completar protocolo e estado online em tempo real pelo canal Socket.IO.
2. Implementar conversas, respostas, anexos e permissões de chamados.
3. Implementar Easy Access, políticas de dispositivo, grupos e equipes.
4. Implementar relatórios, alertas, auditoria e controles de implantação.
5. Validar o cliente R3 em ambiente isolado e, só depois, configurar o endpoint final no build R3.
