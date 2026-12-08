# Rebranding completo e Painel R3

## Identidade do aplicativo

A identidade exibida ao cliente deve ser **R3 Suporte Remoto** em todas as telas e itens do Windows:

- título da janela e nome mostrado no aplicativo;
- janela **Sobre**, conteúdo e links da R3;
- tela de configurações, inclusive o item **Painel**;
- nome do aplicativo em Aplicativos instalados, atalhos, desinstalador e notificações;
- nome exibido do serviço: **R3 Serviço Suporte Remoto**;
- ícones e ilustração de estado vazio; remover a ilustração do canguru e usar a marca R3;
- nome da pasta padrão de instalação, por exemplo `C:\\Program Files\\R3 Suporte Remoto`.

A marca visual do código-fonte upstream e as referências voltadas ao usuário devem ser revisadas em cada atualização. Preservar os avisos de copyright, créditos e licença exigidos pela AGPLv3 no código e na distribuição.

## Estado técnico encontrado em 08/12/2026

O repositório já contém um mecanismo de marca em `branding/brand.json` e `libs/hbb_common/src/brand.rs`. O arquivo atual define `app_name` como `R3 Suporte Remoto`, mas mantém `internal_name` como `HopToDesk`; `featured_png`, `company_url` e `privacy_url` estão vazios. O nome interno é usado pelo programa para a identidade de instalação, inclusive o caminho padrão Windows. Isso explica por que o nome visível R3 pode coexistir com a pasta `HopToDesk`.

Antes de mudar `internal_name`, implementar e revisar a atualização de instalações existentes: serviço, pasta, atalhos, chaves de desinstalação, configurações e dados do usuário. A migração deve evitar uma segunda instalação e preservar a conexão e as configurações atuais. Conferir também os recursos Flutter, a janela Sobre e a imagem usada na lista vazia; a substituição de recursos do mecanismo de marca pode não cobrir essas telas Flutter.

## Painel próprio da R3

O item **Painel** deve abrir um endereço R3 e apresentar o nome e a identidade R3. O produto esperado deve oferecer as funções do painel HopToDesk que forem adotadas pela R3, incluindo gestão de dispositivos, equipes e acesso remoto, organização de clientes/grupos, chamados de suporte e relatórios.

Esse painel web é um sistema separado do aplicativo cliente. O repositório do cliente contém a integração do dispositivo, mas não fornece automaticamente a aplicação web, autenticação, banco de dados e serviços necessários para reproduzir o painel. Antes de trocar o destino do link, desenvolver ou identificar esses componentes R3, configurar o endpoint de integração no cliente e validar o fluxo de vinculação de dispositivo, login, permissões, listagem e conexão. Não deixar o link apontando para o dashboard HopToDesk depois que o endpoint R3 estiver pronto.

Referência pública de funcionalidades: [documentação do HopToDesk Dashboard](https://www.hoptodesk.com/docs) e [página do produto](https://www.hoptodesk.com/dashboard). A lista definitiva de funções R3 deve ser validada com o fluxo operacional da empresa.

## Critérios de conclusão

1. Instalar uma versão nova e confirmar todos os nomes, ícones e links R3 no aplicativo e no Windows.
2. Atualizar da versão atualmente instalada e confirmar que serviço, atalhos, configurações, dados e desinstalação continuam corretos.
3. Abrir o link **Painel** e concluir o fluxo real de autenticação, inclusão/vínculo de dispositivo, gerenciamento e conexão no sistema R3.
4. Conferir a licença e os créditos em **Sobre**, no instalador e no pacote de código-fonte.
