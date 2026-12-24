# dsh-git-panel

Um painel Git no estilo IDE no espaço de trabalho da conversa: branches e histórico de commits, preparação e commit de alterações, diferenças e um navegador de arquivos em uma única aba fixa, além de um indicador de branch no estilo zsh à esquerda da caixa de entrada. Não é preciso alternar para um terminal ou IDE no meio da conversa.

## Repositório

Código-fonte, permissões e limites de dados, e relato de problemas: <https://github.com/xbzbing/dsh-git-panel>

## Recursos

- **Visão geral**: lista de branches e tags, gráfico do histórico de commits e detalhes do commit; clique em um arquivo para ver a diferença dele. O histórico pesquisa por “mensagem / hash” ou “arquivo / caminho”, junto com filtros de autor, data e branch / tag. A coluna de tempo relativo se ajusta ao idioma da interface e, em um painel estreito, o autor e depois o hash são recolhidos.
- **Alterações**: preparar e descartar por arquivo ou em lote, commit e **Amend**, stash e estatísticas de linhas adicionadas·removidas; a lista alterna entre visão plana e árvore de pastas, com preparação e descarte por pasta.
- **Ações Git comuns**: trocar de branch, criar e excluir tags, revert / reset; ações destrutivas pedem confirmação e nada é enviado automaticamente.
- **Git Flow**: iniciar, integrar e concluir branches Feature, Release e Hotfix seguindo as convenções `develop` e `main` / `master`.
- **Mensagens de commit geradas por IA**: por padrão, seguem o estilo dos commits existentes do repositório e usam o modelo da sessão atual, que pode ser fixado na página de detalhes. É possível personalizar as regras de commit e consultar em diálogos o prompt padrão integrado e as instruções finais da configuração salva. **A geração envia o diff e as regras personalizadas ao provedor do modelo escolhido; visualizar prompts não chama o modelo.**
- **Indicador Git na caixa de entrada**: `<repositório> (<branch>)` no estilo zsh, verde quando sincronizado e laranja com alterações não confirmadas; um clique abre o painel. Aparência à escolha: cápsula, texto colorido, texto simples ou desativado; as duas variantes de texto trazem um ícone que segue a página atual do painel (branch ou arquivos).
- **Vários repositórios**: worktrees e repositórios independentes em subdiretórios são detetados automaticamente; após a troca, a visão geral, as alterações e o indicador atuam sobre o repositório escolhido, e um worktree do próprio repositório da sessão pode ser escolhido onde estiver. Também suporta ficheiros de área de trabalho multiroot do VS Code (`.code-workspace`), ativáveis nas definições do plugin (desativado por omissão). A partir do dsh 0.4, os diretórios do ambiente do espaço de trabalho da sessão também aparecem na lista de repositórios.
- **Navegador de arquivos**: pré-visualize código, Markdown (incluindo diagramas mermaid), HTML e imagens, e edite arquivos de configuração no local. Projetos Java/Kotlin dobram caminhos de pacotes por convenção: `src/main/java` vira uma única raiz de código (configurável). Ao ler Markdown, um índice flutuante no canto superior direito fica recolhido em um botão «Índice» e abre com um clique; aberto, marca a seção atual e leva até ela, e volta a ser o botão ou é fechado (nada fica no lugar; ao reabrir o arquivo o botão volta). O leitor em tela cheia cresce com a tela. A pré-visualização de código rastreia cada linha até o seu commit (Git blame): pare o ponteiro sobre uma linha para ver o commit que a alterou por última vez; pode ser desativado nas configurações do plugin.
- **Diferenças e código-fonte**: visualizações unificada / lado a lado / antes / depois com realce de sintaxe, destaque por palavra, expansão de contexto sob demanda e busca no local com <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>F</kbd>. A caixa de diferenças do commit também oferece uma visualização **Arquivo** somente leitura e permite copiar o conteúdo completo dessa versão (estritamente abaixo de 10 MiB).
- **Painel estreito / celular**: o layout se adapta ao tamanho do painel, na barra lateral e no celular.
- **Idiomas**: a interface segue o idioma do sistema do DSH: Simplified Chinese, English, 日本語, Español, Français, Deutsch, Русский e Português.
- **Menús de contexto**: clique direito em arquivos, diretórios, imagens, branches, commits, alterações e stashes; ações destrutivas continuam pedindo confirmação.
