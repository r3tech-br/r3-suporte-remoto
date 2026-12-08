# Site do R3 Suporte Remoto

Esta pasta contém o site estático de `suporte-remoto.gestao.r3tech.app.br`.

## Páginas e arquivos

- `index.html`: download da versão mais recente e notas da atualização.
- `versions.html`: histórico de versões, alterações e instaladores por versão.
- `codigo-fonte.html`: página R3 para baixar o código-fonte e a licença, sem expor ao cliente a navegação do GitHub.
- `r3-logo-512.png`: marca R3 Tech do cabeçalho.
- `downloads/<tag>/R3-Suporte-Remoto-Windows-x64.exe`: instalador espelhado para cada versão.
- `codigo-fonte/<tag>.zip`: código-fonte integral do tag exato, incluindo os avisos de licença.
- `codigo-fonte/AGPL-3.0.txt` e `codigo-fonte/SHA256SUMS.txt`: licença e hashes para conferência.

## Publicar uma versão

1. Publique o release no repositório R3 e confirme qual tag e instalador correspondem à versão.
2. Espelhe o instalador em `downloads/<tag>/`.
3. Gere o ZIP a partir do mesmo tag, valide o conteúdo (incluindo fontes e licença), copie para `codigo-fonte/<tag>.zip` e calcule SHA-256.
4. Atualize `codigo-fonte/SHA256SUMS.txt` e valide os links no site. As páginas consultam a API de Releases para obter números, datas e notas, mas os arquivos apresentados ao cliente ficam no domínio R3.
5. Só divulgue a nova versão depois de confirmar os downloads locais e os hashes.

A publicação deve usar o diretório estático exclusivo desse domínio. Não publique esses arquivos na pasta pública do ERP. Antes de uma publicação do site, preserve cópia dos arquivos que serão substituídos e confira o destino HTTPS.
