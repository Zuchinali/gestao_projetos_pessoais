# Projetos: manual de uso e operação

Ferramenta pessoal de gestão de projetos, para uma pessoa só. Cada **Espaço** tem um Quadro (Kanban), um Gantt, Docs em
Markdown e Bookmarks. Roda no seu computador, guarda tudo num arquivo só e abre no navegador, no computador e no celular.

O que dá para fazer:

- **Quadro**: colunas, cartões que você arrasta ou conclui pelo círculo, ordenar a coluna por prazo ou prioridade, e
  filtros por texto (título, descrição, etiqueta e subtarefa), etiqueta, prioridade, prazo e "só livres".
- **Gantt**: as mesmas tarefas no tempo, com dependências ("bloqueada por") e marcos. Quando um prazo muda e atropela quem
  depende dele, o aviso oferece "Empurrar junto"; sem esse toque, nada anda sozinho.
- **Docs**: textos em Markdown, com histórico de versões. Dá para fixar, duplicar, mover de espaço, imprimir (ou salvar em
  PDF) e ver os anexos.
- **Bookmarks**: links guardados, com busca.
- **Tela Hoje e lembretes**: o que está atrasado, o que vence ou começa hoje, o que está em andamento e os
  próximos 7 dias, dia a dia, com "Adiar" e o próximo passo de cada tarefa. No fim, os projetos sem nenhuma data. No menu
  da tarefa, "Fazer hoje" a traz para cá sem mexer no prazo.
- **Caixa de entrada**: anotar uma ideia na hora e organizar depois. No Android, o app também aparece em "Compartilhar".
- **Aviso da manhã** com o app fechado, e **prazos no Google Agenda** por um endereço particular.
- **Backups pela tela**: baixar, voltar para uma cópia, e um lembrete de quando foi o último.
- **Tarefas que repetem**: por dia, dia útil, semana, mês ou ano, a cada N, contando do prazo ou da conclusão. "Pular esta
  vez" leva à próxima data.
- **Anexos**: arquivos e imagens nas tarefas e nos docs.
- **Busca em tudo** com Ctrl+K, inclusive subtarefas e nomes de anexos. Aberta, já mostra o que você viu por último.
- **Lixeira de 30 dias**, com "Desfazer" na hora de excluir.
- **Arquivar um espaço**: ele sai da frente e da tela Hoje, sem ser apagado. Se ainda há tarefa aberta, o app avisa antes.
- **Instalar como app** e abrir sem conexão. Os espaços e os textos dos docs são copiados sozinhos para o aparelho; as imagens e os anexos, não. No celular, o botão "Instalar app" fica no menu de espaços; no iPhone ele mostra o caminho.
- **Temas claro, escuro e automático** (o do aparelho).

## Começar

Você precisa do **Node 24** ou mais novo. Para conferir a versão instalada:

```
node --version
```

Abra um terminal na pasta do projeto e siga os passos.

1. Instale o que o projeto usa:

   ```
   npm install
   ```

2. Crie o arquivo de configuração, copiando o modelo:

   ```
   copy .env.example .env
   ```

3. Abra o arquivo `.env` no Bloco de Notas e escreva a sua senha depois de `APP_PASSWORD=`.
   Use **12 caracteres ou mais**. Com menos de 8 o servidor não sobe. De 8 a 11 ele sobe, mas mostra um aviso.
   Em produção (quando existe a variável `NODE_ENV=production`, como no Docker) o mínimo é 12.
   Não use o caractere `#` na senha: o que vem depois dele é ignorado. Se quiser usar, escreva a senha entre aspas.

4. Compile a tela:

   ```
   npm run build
   ```

5. Suba o servidor:

   ```
   npm start
   ```

6. Abra http://localhost:3000 no navegador e entre com a senha.

Quando o servidor sobe, ele escreve uma linha parecida com esta:

```
Projetos em http://localhost:3000 | banco C:\Projetos\plat_projetos\data\projetos.db (esquema v6) | 42 tarefa(s)
```

Para parar o servidor, aperte Ctrl+C na janela dele.

Se aparecer "A porta 3000 já está em uso por outro programa", o app já está aberto em outra janela ou outro programa usa
a porta. Feche o outro, ou escolha outra porta no `.env` (por exemplo `PORT=3001`).

### O que dá para configurar no `.env`

| Variável | Para que serve | Se você não definir |
|---|---|---|
| `APP_PASSWORD` | A senha de entrada. | O servidor não sobe. |
| `PORT` | A porta do endereço. | `3000` |
| `DB_PATH` | Onde fica o arquivo do banco de dados. | `data/projetos.db` |
| `BACKUP_DIR` | Onde ficam os backups automáticos. | Pasta `backups` ao lado do banco. |
| `NODE_ENV` | Com o valor `production`, exige senha de 12 e a pasta do banco já criada. | Modo de uso em casa. |
| `CLIENT_IP_HEADER` | Só quando há um proxy na frente do app: o cabeçalho com o endereço de quem acessa. | Em casa, deixe sem. |
| `FLUXIO_URL`, `FLUXIO_TOKEN`, `FLUXIO_SPACE_ID` | Transformar o feedback do Fluxio em cards: veja "Feedback do Fluxio". | Desligado. |
| `AIPLANNER_URL`, `AIPLANNER_TOKEN`, `AIPLANNER_SPACE_ID` | Transformar o feedback do Ai Planner em cards: veja "Feedback do Ai Planner". | Desligado. |

## Atualizar

1. Pare o servidor (Ctrl+C na janela dele).

2. Baixe a versão nova do código. Se a pasta está ligada a um repositório remoto do git:

   ```
   git pull
   ```

3. Instale o que mudou:

   ```
   npm install
   ```

4. Compile a tela de novo:

   ```
   npm run build
   ```

5. Suba o servidor:

   ```
   npm start
   ```

O banco de dados se atualiza sozinho quando o servidor sobe. Se a versão nova muda o formato do banco, o servidor guarda
antes uma cópia inteira dele, na mesma pasta, com um nome como `projetos.antes-v6-20261225103000000.db`. O número depois
de `antes-v` é a versão para a qual o banco foi atualizado; o resto é a data e a hora (no horário UTC). Ficam as 3
cópias mais novas.

Se uma aba do app estiver aberta durante a atualização, ela mostra o aviso "Nova versão disponível · Recarregar".

Se você abrir um banco mais novo com um código mais antigo, o servidor não sobe e avisa: "Este banco é de uma versão
mais nova do app". Nada é alterado. Atualize o código e suba de novo.

## Deixar rodando

O servidor fica ligado enquanto a janela do terminal estiver aberta. Fechar a janela desliga o app.

O jeito mais simples é deixar a janela aberta e minimizada.

Para o app subir sozinho quando você entra no Windows:

1. Abra o Bloco de Notas e escreva estas duas linhas. Troque o caminho se a sua pasta for outra.

   ```
   cd /d C:\Projetos\plat_projetos
   npm start
   ```

2. Salve como `projetos.bat` (no Bloco de Notas, escolha "Todos os arquivos" no tipo).
3. Aperte Win+R, digite `shell:startup` e aperte Enter. Abre a pasta de inicialização do Windows.
4. Mova o `projetos.bat` para essa pasta.

Na próxima vez que você entrar no Windows, uma janela preta abre sozinha: é o servidor. Pode minimizar, mas não feche.

O que acontece quando o PC reinicia:

- O servidor desliga junto. Os dados não se perdem: estão no arquivo do banco.
- Sem o `projetos.bat`, o app só volta quando você rodar `npm start` de novo.
- Com o `projetos.bat`, o app volta quando você entra no Windows (não antes do login).
- Ao subir, o servidor faz o backup do dia, se ainda não existe.
- O que você alterou no navegador com o servidor desligado fica guardado no navegador e é enviado quando ele volta.
- Com o PC desligado ou dormindo, o celular não alcança o app.

## No celular, antes de publicar

Dá para usar no celular sem publicar na internet, desde que ele esteja **na mesma rede Wi-Fi** do computador.

1. No computador, com o servidor rodando, descubra o endereço do computador na rede:

   ```
   ipconfig
   ```

   Procure a linha "Endereço IPv4". É algo como `192.168.0.10`.

2. No celular, abra o navegador e digite esse endereço com a porta, por exemplo `http://192.168.0.10:3000`.
3. Entre com a mesma senha.

Na primeira vez, o Windows pode perguntar se o Node pode aceitar conexões da rede. Permita em redes privadas.
O endereço do computador pode mudar quando o roteador reinicia; se o app parar de abrir no celular, confira o `ipconfig`.

**Aviso honesto.** Os navegadores só liberam alguns recursos em endereços `https://` ou em `localhost`. Pelo endereço da
rede local (`http://192.168...`), estas três coisas **não funcionam**:

- instalar como app;
- abrir sem conexão;
- notificações do navegador.

Pelo mesmo motivo, no celular o app não guarda a última tela para abrir na hora: ele sempre busca os dados no servidor.

O resto funciona: Quadro, Gantt (segure a barra com o dedo para mover; toque num dia para agendar quem não tem data), Docs, Bookmarks, anexos, busca, lixeira, tela
Hoje e o lembrete que aparece dentro do app. Se a conexão cair com o app aberto, o que você alterar fica guardado e é
enviado quando ela voltar.

No computador, em `http://localhost:3000`, as três coisas funcionam. Para instalar, use a opção de instalar do próprio
navegador.

Pela rede local a conversa entre o celular e o computador não é cifrada. Use só na rede da sua casa, não em Wi-Fi público.

## Caixa de entrada, compartilhar e atalhos do ícone

- **Anotar** (a lâmpada no alto da tela, ou embaixo no celular; tecla `I`) guarda uma ideia sem perguntar espaço nem
  coluna. Ela fica na **Caixa de entrada**, na barra lateral. Lá, **Organizar** a transforma em tarefa, bookmark ou doc
  de um espaço. Funciona sem conexão.
- **Compartilhar** (Android, com o app instalado): em outro app, escolha Compartilhar → Projetos. Um link já vem como
  bookmark e um texto como tarefa, no último espaço usado. Nada é salvo antes de você tocar em "Guardar". Entram textos
  e links, não fotos nem arquivos.
- **Segurar o ícone** do app instalado mostra três atalhos: Nova tarefa, Hoje e Buscar.
- **Número no ícone**: as atrasadas mais as de hoje. Aparece no app instalado no computador (Edge ou Chrome). No Android
  o Chrome não mostra o número: o ícone ganha só um ponto quando há uma notificação.

Quem instalou o app antes desta versão pode esperar até um dia para o Android atualizar os atalhos e o "Compartilhar".
Se não aparecerem, desinstale e instale de novo: os dados ficam no servidor.

## Aviso da manhã

Em **Ajustes → Aviso da manhã**, ligue em cada aparelho e escolha a hora. Chega uma notificação por dia, mesmo com o app
fechado: "3 atrasadas e 2 para hoje". Tocar nela abre a tela Hoje. Em dia sem nada, não chega nada.

- Precisa do endereço `https://` e do servidor ligado na hora. Se ele estiver parado, tenta por até 3 horas.
- "Enviar um teste" manda um aviso na hora.
- A mensagem passa pelo serviço de avisos do navegador (Google, Mozilla, Microsoft ou Apple), cifrada: ele não a lê.
- "Sair" desliga o aviso no aparelho; ao entrar de novo ele volta sozinho.

## Prazos no Google Agenda

Em **Ajustes → Prazos no calendário**, crie o endereço e adicione-o ao Google Agenda **pelo computador** (Outras agendas
→ Do URL). Cada tarefa aberta com prazo vira um evento de dia inteiro, e aparece também no celular.

- Precisa do app publicado: o Google não alcança o `localhost`.
- **Quem tiver o endereço lê os títulos e os prazos, sem senha.** "Trocar endereço" e "Desligar" cortam o antigo na hora.
- O Google relê o endereço quando quer: uma mudança pode levar horas para aparecer.

## Feedback do Fluxio

A cada 5 minutos o servidor busca o feedback novo do Fluxio e cria um card para cada um, no fim da primeira coluna não
concluída do espaço escolhido. O título traz o tipo e a primeira linha ("Bug: O botão não responde"); a descrição, o
resto da mensagem, a página e a hora. Quem enviou não aparece no card. Na primeira vez entram também os antigos, até 500.

Para ligar, defina as três variáveis no painel da hospedagem (ou no `.env`) e suba de novo:

| Variável | Valor |
|---|---|
| `FLUXIO_URL` | O endereço publicado do Fluxio, com `https://`. |
| `FLUXIO_TOKEN` | O mesmo valor da variável `ADMIN_METRICS_TOKEN` do Fluxio. |
| `FLUXIO_SPACE_ID` | O número no endereço do espaço: em `#/e/3/quadro`, é `3`. |

- Ligue num servidor só: um segundo, com outro banco, criaria os cards dele também.
- Card editado, movido ou excluído não é recriado, nem depois de voltar a um backup.
- Se o Fluxio estiver fora do ar, o que faltou entra depois. O motivo da falha fica no registro do servidor.
- O token também abre as métricas do Fluxio: trate como senha. Para trocar, mude nos dois lados.

## Feedback do Ai Planner

Funciona como o do Fluxio, com outras três variáveis e uma diferença: **o card traz o e-mail de quem enviou**, junto da
tela e da hora. Quem mandou só a categoria aparece como "Elogio: (sem texto)". Os dois podem ficar ligados ao mesmo tempo.

| Variável | Valor |
|---|---|
| `AIPLANNER_URL` | O endereço publicado do Ai Planner, com `https://` e terminando em `/api`. |
| `AIPLANNER_TOKEN` | O mesmo valor do segredo `FEEDBACK_EXPORT_TOKEN` do Ai Planner (32 caracteres ou mais). |
| `AIPLANNER_SPACE_ID` | O número no endereço do espaço: em `#/e/3/quadro`, é `3`. |

- O token abre o texto e o e-mail de todos os feedbacks: trate como senha.
- Quem excluir a conta no Ai Planner continua nos cards: procure o e-mail na busca e exclua à mão.

## Trocar a senha

Em **Ajustes → Senha e aparelhos**, digite a senha atual e a nova (12 caracteres ou mais). Os outros aparelhos saem na
hora. "Sair dos outros aparelhos" faz só isso, sem trocar a senha.

A senha trocada pela tela vale no lugar da `APP_PASSWORD`, que continua sendo a saída para quem esquece: veja abaixo.

## Esqueci a senha

**Se você já trocou a senha pela tela**, ela não está escrita em lugar nenhum. Mude a `APP_PASSWORD` para um valor
**diferente do atual** (no `.env` ou no painel da hospedagem) e reinicie: a da tela é esquecida e vale esta.

Se não trocou, a senha fica no arquivo `.env`, na pasta do projeto, na linha `APP_PASSWORD=`.

1. Abra o `.env` no Bloco de Notas. Você pode ler a senha ali, ou trocar por outra.
   Não use o caractere `#` na senha: o que vem depois dele é ignorado. Se quiser usar, escreva a senha entre aspas.
2. Se trocou, salve, pare o servidor (Ctrl+C) e suba de novo:

   ```
   npm start
   ```

Trocar a senha **encerra todas as sessões abertas**: todo aparelho precisa entrar de novo com a senha nova.
Sem trocar a senha, uma sessão dura 180 dias.

Depois de 10 senhas erradas em 15 minutos, o app responde "Muitas tentativas. Espere 15 minutos." Reiniciar o servidor
zera essa contagem.

## Backups e restaurar

Tudo fica num arquivo só: `data/projetos.db`. Os anexos ficam dentro dele.

### Backup automático

- O servidor faz **uma cópia por dia**: ao subir e, se ele fica sempre ligado, em até uma hora depois que o dia vira.
- As cópias ficam em `data/backups`, com nomes como `projetos-2026-12-25.db`.
- Ficam as **14 mais novas**. As mais antigas são apagadas.
- Para guardar em outro lugar, defina `BACKUP_DIR` no `.env` com o caminho da pasta.
- Cada cópia é conferida antes de valer. Se a conferência falha, ela é descartada e o servidor avisa no terminal.

Três coisas para saber:

- **Os backups levam os anexos.** Cada cópia tem o tamanho do banco inteiro, então a pasta de backups chega a ocupar
  até 14 vezes o tamanho do banco. Com muitos anexos, ela cresce junto.
- **O backup do dia é do começo do dia.** O que você fizer depois só entra na cópia do dia seguinte.
- **Os backups ficam no mesmo disco do banco.** Se o disco estragar, vão os dois. De vez em quando, copie um backup
  para outro lugar (um pendrive, uma pasta sincronizada), ou aponte `BACKUP_DIR` para outro disco.

### A tela Backups

Na barra lateral, **Backups** mostra há quantos dias saiu a última cópia do servidor. Fica em vermelho se nunca saiu uma
ou se faz mais de 14 dias. O app não manda cópias sozinho para outro lugar: baixe e guarde onde preferir. Na tela:

- **Baixar backup de agora** baixa o banco como ele está neste momento, com o nome `projetos-AAAA-MM-DD.db`.
- Cada cópia do servidor aparece com data e tamanho, e dá para **Baixar** ou **Voltar para esta cópia**.
- **Enviar uma cópia baixada** põe na lista um arquivo que estava com você (até 300 MB), para poder voltar a ele.

Voltar para uma cópia troca espaços, tarefas, docs, bookmarks, anexos e caixa de entrada em todos os aparelhos. Antes
disso o estado atual entra na lista, então dá para voltar atrás; essas cópias ficam por 14 dias. Das enviadas ficam as 3 últimas. A
senha, o endereço do calendário e os avisos não mudam.

### Restaurar pelo terminal

Serve quando o app não abre, ou para bancos muito grandes. Troca o arquivo do banco inteiro por um backup, inclusive a
senha trocada pela tela e o endereço do calendário. O estado atual é guardado antes, então dá para voltar atrás.

1. **Pare o servidor** (Ctrl+C na janela dele). Sempre faça isso primeiro.

2. Rode o comando com o caminho do backup:

   ```
   npm run restaurar -- data/backups/projetos-2026-12-20.db
   ```

3. Leia a resposta. Se deu certo, ela diz "Banco restaurado" e onde ficou o estado anterior, num arquivo como
   `data/projetos.antes-de-restaurar-2026-12-25-1543.db`.

4. Suba o servidor:

   ```
   npm start
   ```

O comando recusa, sem alterar nada, quando:

- o app está aberto ("O app está aberto: feche-o e rode de novo.");
- o arquivo não existe, não é um banco íntegro ou não é um backup deste app;
- o backup é de uma versão mais nova do app.

Para **desfazer** uma restauração, restaure o arquivo `antes-de-restaurar` do mesmo jeito. Espere um minuto entre duas
restaurações: o nome da cópia leva a hora e o minuto, e a segunda é recusada se o nome já existir.

O comando descobre se o app está aberto perguntando na porta do `.env` (ou na 3000). Se o app estiver rodando em outra
porta, ele não percebe. Por isso o passo 1 vale sempre.

### As cópias "antes-v" e "antes-de-restaurar"

- `projetos.antes-v<N>-<data e hora>.db`: feita pelo servidor antes de atualizar o banco para a versão N (veja
  "Atualizar"). Ficam as 3 mais novas. Dá para restaurar uma delas com `npm run restaurar`; ao subir, o servidor
  atualiza o banco de novo.
- `projetos.antes-de-restaurar-<data>-<hora>.db`: feita pelo `npm run restaurar`. Nenhuma é apagada sozinha. Apague à
  mão as que não precisar mais.

## Lixeira

- Excluir uma tarefa, um doc, um bookmark ou uma coluna vazia não pede confirmação. O item vai para a lixeira e aparece
  o aviso "Tarefa excluída · Desfazer" por 8 segundos.
- Excluir um espaço pede confirmação e diz o que vai junto (tarefas, docs e bookmarks). Ele também vai para a lixeira.
- Excluir uma coluna com tarefas pergunta antes para qual coluna elas vão. Nesse caso não há "Desfazer".
- A tela **Lixeira**, na barra lateral, mostra o que foi excluído. Cada item tem "Restaurar" e "Excluir de vez".
- Os itens ficam **30 dias**. Depois disso são apagados de vez, sozinhos; cada um mostra em quantos dias some. A limpeza roda de hora em hora, sempre depois
  do backup do dia.
- "Esvaziar lixeira" apaga tudo de uma vez, para sempre.
- Item de um espaço que também foi excluído só volta depois de restaurar o espaço.
- Tarefa restaurada cuja coluna não existe mais volta para a primeira coluna.

O que acontece com os **anexos**:

- Quando uma tarefa ou um doc vai para a lixeira, os anexos continuam guardados e voltam junto ao restaurar.
- Os anexos só são apagados de vez quando o dono sai da lixeira de vez (30 dias, "Excluir de vez" ou "Esvaziar lixeira").
- Um anexo removido sozinho mostra "Anexo removido · Desfazer" e também some de vez depois de 30 dias.
- Enquanto um anexo ocupa espaço na lixeira, ele continua contando no tamanho do banco e dos backups.

## Atalhos de teclado

Aperte `?` no app para ver esta lista. Os atalhos de uma tecla só valem quando o cursor não está num campo de texto.

**Em qualquer tela**

| Tecla | O que faz |
|---|---|
| `1` `2` `3` `4` | Quadro, Gantt, Docs e Bookmarks |
| `H` | Hoje: o que está atrasado e o que vence nos próximos dias |
| `N` | Nova tarefa, inclusive na tela Hoje |
| `I` | Anotar uma ideia na caixa de entrada |
| `Ctrl` + `K` | Buscar em tudo, ir para um espaço ou rodar uma ação |
| `/` | Filtrar as tarefas; nos Docs e nos Bookmarks, buscar; sem campo na tela, buscar em tudo |
| `T` | No Gantt, ir para hoje |
| `?` | Abrir a lista de atalhos |

**Quadro, com o foco num cartão**

| Tecla | O que faz |
|---|---|
| Setas | Andar de cartão em cartão |
| `Enter` | Abrir a tarefa |
| `Espaço` | Pegar o cartão: as setas levam, Espaço solta |
| `Esc` | Cancelar o arraste |

**Gantt, com o foco numa barra**

| Tecla | O que faz |
|---|---|
| Setas laterais | Mover a barra 1 dia |
| `Shift` + setas | Mudar a duração |
| `Enter` | Abrir a tarefa |

`1` a `4` e `T` precisam de um espaço aberto.

## Docker (opcional)

Você não precisa do Docker para usar o app. Esta parte serve para ensaiar, no seu computador, o app rodando dentro de
um contêiner. Os comandos abaixo foram ensaiados no PowerShell.

O contêiner guarda os dados num **volume** próprio do Docker, separado da pasta `data`. Ele começa vazio: não enxerga
os dados do app que você roda com `npm start`.

1. Construa a imagem. Os testes rodam dentro da construção; se algum falhar, a imagem não sai.

   ```
   docker build -t projetos .
   ```

2. Guarde a senha numa variável do terminal. Troque o texto entre aspas pela sua senha, com 12 caracteres ou mais.

   ```
   $env:APP_PASSWORD = 'escreva aqui a sua senha'
   ```

3. Suba o contêiner:

   ```
   docker run -d --name projetos --restart unless-stopped --log-opt max-size=10m --log-opt max-file=3 -p 3000:3000 -v projetos-dados:/data -e APP_PASSWORD projetos
   ```

4. Confira se está saudável. A resposta esperada é `healthy`, em poucos segundos.

   ```
   docker inspect projetos --format '{{.State.Health.Status}}'
   ```

5. Veja o que o servidor escreveu:

   ```
   docker logs projetos
   ```

6. Abra http://localhost:3000.

Se a porta 3000 já estiver em uso pelo app normal, troque o primeiro número, por exemplo `-p 3001:3000`, e abra
http://localhost:3001. Para o contêiner contar os dias no horário do Brasil (o backup do dia usa isso), acrescente
`-e TZ=America/Sao_Paulo` ao comando do passo 3.

### O volume é obrigatório

O pedaço `-v projetos-dados:/data` cria um volume: um lugar fora do contêiner onde ficam o banco e os backups.
Sem ele, os dados morariam dentro do contêiner e sumiriam na primeira vez que ele fosse recriado, por exemplo ao
atualizar. Por isso, sem o volume o servidor **se recusa a subir** e avisa:

```
A pasta /data não existe. Monte um volume nela para os dados não se perderem ao recriar o contêiner (sem contêiner: crie a pasta e suba de novo).
```

Com senha de menos de 12 caracteres, ou sem senha, o contêiner também não sobe e diz o motivo.

### Atualizar o contêiner

Os dados ficam no volume, então recriar o contêiner não os apaga.

```
docker build -t projetos .
```

```
docker stop projetos
```

```
docker rm projetos
```

Depois, repita os passos 2 e 3 (a senha guardada no terminal some quando ele fecha).

### Restaurar um backup no contêiner

Sempre com o contêiner parado.

1. Veja os backups que existem:

   ```
   docker exec projetos ls /data/backups
   ```

2. Pare o contêiner:

   ```
   docker stop projetos
   ```

3. Restaure, trocando a data pelo backup escolhido:

   ```
   docker run --rm -v projetos-dados:/data projetos node scripts/restaurar.ts /data/backups/projetos-2026-12-20.db
   ```

4. Ligue de novo:

   ```
   docker start projetos
   ```

O estado anterior fica em `/data/projetos.antes-de-restaurar-<data>-<hora>.db`, dentro do volume.

## Desempenho

Medido com 1.000 tarefas: num espaço com 600 tarefas, 500 delas numa coluna só, o quadro abre em cerca de um quarto de
segundo no computador (0,26 s na primeira visita, 0,18 s nas seguintes). Os dados desse espaço pesam 353 kB e viajam
comprimidos em 29 kB; o servidor responde em menos de 10 ms. Arrastar um cartão acompanha o mouse sem atraso (13 ms por
movimento); pegar o cartão leva cerca de um quarto de segundo, uma vez por arraste. Digitar no filtro responde em 10 ms
por tecla, e abrir uma tarefa ou o Gantt, em menos de um décimo de segundo. Num aparelho quatro vezes mais lento, perto
de um celular, abrir esse mesmo quadro leva 1,3 s e pegar um cartão, 1,2 s.

Medido em 25/12/2026 num notebook Intel Core 7 240H com 32 GB, Windows, Edge sem janela, servidor e navegador na mesma
máquina. O aparelho lento é uma simulação do navegador, não um celular de verdade.

| O que | No computador | Aparelho 4 vezes mais lento |
|---|---|---|
| Abrir o quadro, primeira visita | 258 ms | 1.264 ms |
| Abrir o quadro, visitas seguintes | 175 ms | 962 ms |
| Arrastar com o mouse, cada movimento | 13 ms | 38 ms |
| Pegar um cartão (uma vez por arraste) | 249 ms | 1.156 ms |
| Mover com o teclado, cada seta | 20 ms | 99 ms |
| Soltar o cartão e gravar | 90 ms | 451 ms |
| Filtro, cada tecla | 10 ms | 37 ms |
| Abrir o painel de uma tarefa | 66 ms | 355 ms |
| Abrir o Gantt | 68 ms | 464 ms |

Tamanhos: a resposta do espaço de 600 tarefas tem 352.974 bytes e viaja em cerca de 28,6 kB (8% do tamanho). O script e
o estilo da tela somam 592.882 bytes, 183.924 comprimidos.

O que continua caro: pegar um cartão numa coluna de centenas de cartões, porque a biblioteca de arraste mede todos eles.
A medição usou uma coluna de 500 cartões de propósito, para forçar o limite.

Para repetir a medição (precisa do Edge ou do Chrome instalado; leva cerca de um minuto):

```
npx vite build
```

```
node test/e2e/medir.ts
```

Para simular o aparelho lento (demora um pouco mais):

```
node test/e2e/medir.ts --cpu 4
```

Os tempos variam de 20 a 30% entre uma sessão e outra. Só compare medições feitas uma logo depois da outra.

## Para quem for mexer no código

| Pasta | O que tem |
|---|---|
| `server/` | Servidor: API em JSON, login, backups, anexos e os arquivos da tela. Só módulos do próprio Node. |
| `shared/` | Tipos e funções usados pelos dois lados. |
| `src/` | A tela, em React. `api.ts` e `store.ts` cuidam do estado e da fila de gravações. |
| `src/views/` | Uma tela por arquivo: Quadro, Gantt, Docs, Bookmarks, Hoje, Lixeira, Busca, painel da tarefa. |
| `public/` | Ícones, o manifesto do app instalado e o `sw.js`, que faz o app abrir sem conexão. |
| `scripts/` | `semear.ts` (banco de mentira), `restaurar.ts` (restaurar backup), `icones.ts` (gera os ícones). |
| `test/` | Testes de unidade. Em `test/e2e/`, os testes que abrem a tela de verdade. |
| `docs/superpowers/` | A especificação (`specs/`) e os planos (`plans/`). |

Para desenvolver, rode os dois comandos em terminais separados e abra http://localhost:5173.

```
npm run dev:api
```

```
npm run dev
```

Conferir tudo de uma vez (tipos, os 281 testes de unidade e a compilação):

```
npm run check
```

Testes de tela (92 cenários, pouco mais de um minuto; usam o Edge ou o Chrome já instalado):

```
npm run test:e2e
```

Criar um banco de mentira para testar sem tocar nos seus dados. O arquivo não pode existir nem ficar numa pasta chamada
`data`. `--tarefas` é opcional; o padrão é 1000.

```
npm run semear -- C:\temp\teste.db --tarefas 200
```

Para abrir o app com esse banco, numa porta que não seja a do app de verdade (PowerShell). O que você define no terminal
vale mais que o `.env`.

```
$env:DB_PATH = 'C:\temp\teste.db'
```

```
$env:PORT = '3998'
```

```
npm start
```

Para saber se um servidor está de pé, sem senha: `http://localhost:3000/healthz` responde `{"ok":true}`.

Princípios da casa:

- **Servidor sem dependências.** Ele usa só o Node (`node:http`, `node:sqlite`). Os pacotes do `package.json` são da
  tela e das ferramentas de desenvolvimento.
- **O menor código que resolve.** Recurso do navegador ou do Node antes de código próprio; nada "para depois".
- **Atalho com teto conhecido leva um comentário `ponytail:`**, dizendo o limite e quando trocar.
- **Mudança no banco é sempre uma migração nova** no fim de `MIGRATIONS` (`server/db.ts`). Nunca edite uma antiga.
- **Visual**: design system "zuchinali". As regras estão no comentário do topo de `src/styles.css`.
- Textos de tela, comentários, mensagens e nomes de teste em português.

## Limites conhecidos

- **Uma pessoa só.** Há uma senha única, sem contas nem permissões. Rode uma instância só: o banco não é compartilhado.
- **O aviso da manhã é um por dia.** Não há aviso por tarefa nem por hora.
- **Anexos**: até 10 MB por arquivo e 50 por tarefa ou doc. Enviar um anexo precisa de conexão. Imagens PNG, JPEG, GIF
  e WebP abrem na tela; os outros tipos só baixam.
- **Dois aparelhos**: o que muda num aparece no outro em até 60 segundos. Se a mesma tarefa mudar nos dois, etiquetas e
  subtarefas são juntadas e as duas versões da descrição ficam no texto. Nos docs, você escolhe qual versão fica.
- **Gantt**: as linhas de dependência desviam umas das outras e de barras, marcos e títulos quando há espaço. Num trecho
  muito cheio, uma linha pode passar por trás de um marco ou descer encostada em outra linha.
- **Backups no mesmo disco do banco**, como explicado em "Backups e restaurar".
- **Não foi testado em aparelho de verdade.** O uso no celular (toque longo para arrastar, instalar na tela inicial,
  notificações) foi conferido só em simulação, num navegador de computador com tela de celular. Os tempos do "aparelho
  lento" também são simulados.
- **Docker**: ensaiado só neste computador. Não foi testado numa hospedagem, nem a atualização do banco dentro do
  contêiner, nem copiar backups para fora do volume.
