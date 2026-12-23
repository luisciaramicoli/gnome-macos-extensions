# Extensões GNOME inspiradas no macOS

Extensões que fiz para deixar o meu Fedora com GNOME parecido com o macOS, com animações mais suaves. Cada uma funciona separada, então dá para usar só as que interessam.

> Feitas e testadas no **GNOME 51** com Wayland. Elas alteram partes internas do GNOME Shell e podem parar de funcionar em outras versões.

| Extensão | O que faz |
|---|---|
| `dock` | Ícones que ampliam ao passar o mouse e pulam ao abrir um app. Complementa o Dash to Dock |
| `spotlight` | Busca flutuante de apps, arquivos, ajustes e calculadora (Super+Espaço) |
| `control-center` | Menu rápido no estilo da Central de Controle, com Tocando Agora |
| `notifications` | Notificações no canto superior direito, deslizando da lateral |
| `apple-menu` | Menu do logo na barra: sobre, ajustes, itens recentes, forçar encerrar e desligar |
| `topbar` | Nome do app em foco à esquerda e relógio à direita |
| `windows` | Zoom suave ao abrir e fechar janelas, e encaixe animado |
| `hud` | Alt+Tab com ícones grandes e indicador de volume e brilho |
| `launchpad` | Grade de apps 7×5 em tela cheia |
| `lockscreen` | Tela de bloqueio com relógio grande e campo de senha arredondado |
| `menus` | Menus de botão direito compactos, com seleção azul |

## Requisitos

- GNOME Shell 51
- [Dash to Dock](https://extensions.gnome.org/extension/307/dash-to-dock/) para a extensão `dock`
- [Blur my Shell](https://extensions.gnome.org/extension/3193/blur-my-shell/), opcional, para o efeito de vidro
- Fonte Inter, opcional. As fontes da Apple não estão incluídas

A extensão `windows` substitui o Burn My Windows: não use as duas ao mesmo tempo.

## Instalar

```bash
git clone https://github.com/luisciaramicoli/gnome-macos-extensions.git
cd gnome-macos-extensions
./instalar.sh                  # todas
./instalar.sh dock spotlight   # só algumas
```

Saia da sessão, entre de novo e ative cada extensão no app **Extensões** ou pelo terminal:

```bash
gnome-extensions enable macos-dock@luis.local
```

## Remover

```bash
gnome-extensions disable macos-dock@luis.local
rm -r ~/.local/share/gnome-shell/extensions/macos-dock@luis.local
```

Ao serem desativadas, as extensões devolvem o comportamento original do GNOME.

---

Projeto pessoal, sem ligação com a Apple. macOS, Launchpad e Spotlight são marcas da Apple Inc.
