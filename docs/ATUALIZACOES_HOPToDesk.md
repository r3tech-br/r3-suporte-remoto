# Atualizações do HopToDesk no R3 Suporte Remoto

## Como este repositório se relaciona com o HopToDesk

O R3 Suporte Remoto é mantido neste repositório independente: [r3tech-br/r3-suporte-remoto](https://github.com/r3tech-br/r3-suporte-remoto). Ele deriva do projeto open source [hoptodesk/hoptodesk](https://github.com/hoptodesk/hoptodesk), distribuído sob GNU AGPL versão 3. O repositório R3 não é um fork conectado automaticamente ao projeto original. Por isso, atualizações do HopToDesk precisam ser avaliadas e incorporadas deliberadamente.

## Rotina para avaliar uma nova versão upstream

1. Atualize as referências e tags do projeto original:
   ```bash
   git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/hoptodesk/hoptodesk.git
   git fetch upstream --tags
   ```
2. Compare a versão upstream com a base R3 e leia os commits, arquivos de compilação, dependências e avisos de segurança. Não integre uma versão inteira sem revisar as alterações.
   ```bash
   git log --oneline --decorate --max-count=30 upstream/main
   git diff --stat <tag-atual> <tag-upstream>
   git diff <tag-atual> <tag-upstream> -- Cargo.toml Cargo.lock
   ```
3. Abra uma branch de trabalho a partir de `main`. Integre as alterações necessárias por commits selecionados ou merge controlado; resolva conflitos preservando as personalizações R3. Nunca sobrescreva sem revisão a marca, o nome do produto, o serviço Windows `R3 Serviço Suporte Remoto`, as telas/localização do instalador, as configurações de build ou o site.
   ```bash
   git switch main
   git pull --ff-only origin main
   git switch -c upstream/hoptodesk-<versao>
   ```
4. Revise os diffs, compile o instalador Windows, confirme o nome/identidade R3 e faça a revisão funcional antes de abrir PR para `main`. Todo hotfix R3 deve ser incorporado ao caminho principal e à próxima versão; não deixe correções somente em branches temporárias.
5. Após publicar a versão R3, registre as notas de alteração e disponibilize no site os arquivos daquela mesma versão.

## Publicação do código, licença e instalador no domínio R3

A página para clientes é [suporte-remoto.gestao.r3tech.app.br](https://suporte-remoto.gestao.r3tech.app.br/). Os downloads apresentados ao cliente devem usar arquivos hospedados no domínio R3:

- Instalador: `website/downloads/<tag>/R3-Suporte-Remoto-Windows-x64.exe`
- Código-fonte do mesmo tag: `website/codigo-fonte/<tag>.zip`
- Texto da licença: `website/codigo-fonte/AGPL-3.0.txt`
- Hashes SHA-256 dos arquivos: `website/codigo-fonte/SHA256SUMS.txt`

Para cada release, gere o arquivo de código-fonte a partir do tag exato, inclua as fontes completas e os avisos/licença, valide o ZIP e calcule SHA-256. Copie o instalador, o ZIP do código, a licença e o hash para os caminhos do site antes de divulgar a versão. Confirme que cada URL do site responde e que o hash publicado confere com o arquivo. A página não deve mandar o cliente para a interface do GitHub.

## Licença

Preserve os avisos de copyright e a licença AGPLv3 ao modificar ou distribuir o programa. A licença exige que o código-fonte correspondente esteja disponível nas condições previstas por ela, inclusive para usuários que interagem com uma versão modificada remotamente. Consulte o texto completo distribuído com o programa e procure orientação jurídica para decisões específicas de conformidade.
