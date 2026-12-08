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

## Situação da implementação em 08/12/2026

Na PR #7, em revisão:
- Nome público retornado ao Flutter: R3 Suporte Remoto.
- Pasta padrão das novas instalações Windows: `C:\\Program Files\\R3 Suporte Remoto`.
- Atalhos, pasta do menu Iniciar e registro de Aplicativos instalados usam o nome R3.
- Serviço, executável, protocolo e dados internos continuam usando a identidade interna HopToDesk para preservar atualizações existentes.
- A janela Sobre usa a página da R3 e copyright R3 Tech.
- Ilustração de estado vazio substituída pela marca R3.

Limitação conhecida: instalações que já tinham uma pasta registrada como `C:\\Program Files\\HopToDesk` continuam atualizando nessa pasta. Migrar arquivos e serviço sem interromper conexões exige um fluxo de atualização próprio; ainda não foi implementado nem validado.

## Painel próprio da R3

O item **Painel** deve abrir um endereço R3 e apresentar a identidade R3. O painel precisa reproduzir as funções que a R3 decidir oferecer, com o mesmo fluxo de vínculo do cliente. A documentação pública atual lista estas áreas:

- dispositivos, grupos/clientes, convites, status em tempo real e acesso não supervisionado;
- equipes, convites de técnicos, papéis/permissões, autenticação em dois fatores e SSO;
- saúde dos dispositivos, alertas, notificações e histórico;
- chamados, anexos, conversas, atribuição, SLA e satisfação;
- sessões, gravações, relatórios de dispositivos e equipe, trilha de auditoria e exportação;
- implantação, políticas de acesso, automações, integrações com ITSM/webhooks e API;
- assistente de IA e servidor MCP, caso a R3 queira oferecer esses recursos.

Referências oficiais: [documentação do painel](https://www.hoptodesk.com/docs) e [página do produto](https://www.hoptodesk.com/dashboard).

O painel não está neste repositório. O código disponível é o cliente e a integração de dispositivos; não inclui aplicação web, autenticação, banco de dados, permissões ou serviços do painel. Para entregar as mesmas funções, será necessário criar um serviço web R3 e implementar os fluxos cliente-servidor compatíveis. A PR #7 atualiza a identidade do cliente, mas mantém o destino atual do link **Painel** até o servidor R3 estar disponível.

## Endereço e implantação R3

Endereço escolhido para o novo serviço: `https://painel.suporte-remoto.gestao.r3tech.app.br`.

O usuário confirmou que o Registro.br já aponta `painel.suporte-remoto.gestao.r3tech.app.br` para `179.199.137.215`, o mesmo IP do site de downloads. A configuração Nginx do painel ainda não foi publicada. O painel está em revisão na PR #8; a configuração do cliente já aponta para esse domínio, portanto a nova versão do cliente não deve ser distribuída até o servidor estar implantado e homologado com TLS.

O painel deve ser um serviço isolado do ERP, com API, interface web, PostgreSQL próprio e canal Socket.IO. A implantação deve ter variáveis e segredos separados; não compartilhar o banco do ERP. O servidor da R3 já executa Docker e PostgreSQL, mas a existência de infraestrutura não substitui a implementação do produto.

### Entregas por etapa

1. Cadastro de conta/equipe, autenticação, papéis e convites seguros.
2. API compatível com o cliente R3: validação de convite, vínculo e registro do dispositivo, Easy Access e atualização de estado via Socket.IO.
3. Interface para listar, agrupar e conectar dispositivos, além de administrar usuários e permissões.
4. Chamados, conversas e anexos pelo cliente, com atribuição e histórico.
5. Saúde, alertas, sessões, relatórios e auditoria.
6. Integrações avançadas (deploy em massa, SSO, automações, MCP/IA) após revisar segurança e prioridade operacional.

A PR #8 implementa o primeiro corte da API e do painel: conta e sessão, perfis de usuário, convites, vínculo de dispositivo, presença Socket.IO, chamados, conversa, anexos e Easy Access temporário. Ela permanece em rascunho e ainda precisa de validação integrada com PostgreSQL, navegador, cliente Windows e Nginx/TLS. Não inclui relatórios completos, alertas, gravações, integrações avançadas ou avatar verificado; o navegador também não inicia uma sessão remota sem o serviço de rede do cliente.

## Integração encontrada no cliente

A versão atual do cliente abre conexão HTTP e Socket.IO com `dashboard.hoptodesk.com`. As operações HTTP encontradas em `src/dashboard.rs` incluem:

- convite e vínculo do dispositivo: `validateInvite`, `getShareInvite`, `registerDevice`, `getNetworkSettingsByInvite`;
- acesso fácil: `checkEasyAccess`, `verifyEasyAccess`;
- chamados e conversa: `submitTicket`, `getMyTickets`, `getCustomerConversation`, `getAttachments`, `addCustomerReply`, `customerUploadAttachment`;
- suporte e identidade visual: `uploadSupportLogs`, `getBranding`, `avatarMintToken`.

A PR #8 implementa as ações centrais desta lista para dispositivos e chamados. `avatarMintToken` e os recursos web avançados permanecem pendentes; telas de logs e relatórios também não estão incluídas. A listagem e respostas do cliente precisam ser verificadas com o executável Windows antes de apontar um build público para o servidor R3.

## Critérios de conclusão

1. Instalar uma versão nova e confirmar todos os nomes, ícones e links R3 no aplicativo e no Windows.
2. Atualizar da versão atualmente instalada e confirmar que serviço, atalhos, configurações, dados e desinstalação continuam corretos.
3. Abrir o link **Painel** e concluir o fluxo real de autenticação, inclusão/vínculo de dispositivo, gerenciamento e conexão no sistema R3.
4. Conferir a licença e os créditos em **Sobre**, no instalador e no pacote de código-fonte.
