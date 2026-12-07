# Página de download do R3 Suporte Remoto

Esta pasta contém a página estática para `suporte-remoto.gestao.r3tech.app.br`.

## Arquivos

- `index.html`: página responsiva em português; busca a versão mais recente na API pública de Releases do GitHub e libera o botão quando encontra um `.exe`.
- `r3-logo-512.png`: marca R3 Tech usada no cabeçalho.

Enquanto não houver um executável Windows publicado em Releases, a página informa que a primeira versão está em preparação e mantém o botão indisponível. Isso evita oferecer o aplicativo original do HopToDesk como se fosse a edição R3.

## Publicação

Publicar o conteúdo desta pasta como site estático no diretório exclusivo do domínio. Não colocar os arquivos no diretório público do ERP. Habilitar HTTPS e preservar o conteúdo atual em backup antes da primeira publicação. O rollback consiste em restaurar o backup do diretório do domínio.
