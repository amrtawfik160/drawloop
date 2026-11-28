import { CHART_KINDS } from "./server/chart.js";
import { TOPICS as LIBRARY_TOPICS } from "./server/catalog.js";

// The one place agent guidance lives. The CLI (`drawloop guide`), the MCP `guide` tool and the
// MCP server instructions all read from here, so docs and skills point at it and never restate it.

export const INSTRUCTIONS =
  "drawloop is a live Excalidraw board shared with the user. Call guide before your first draw: it has the loop to follow and the element format.";

const LOOP = `# drawloop: the loop

drawloop is a live Excalidraw board. You draw on it. The user edits it by hand and writes to you in the chat beside it.

1. open: start or attach to a board. Pass board to keep the diagram as a .excalidraw file in the user's repo. Give the user the url it returns. Each file is its own board with its own url and chat, and your later calls go to the board you opened.
2. draw: add or change elements. For a diagram of more than a few shapes, pass layout and leave out x and y: drawloop places the shapes, sizes the frames and routes the arrows. The result lists layout_warnings. Fix each one before you move on.
3. poll: wait for the user. It returns when they press Send, with:
   - messages: what they wrote, and in "about" the elements each message points at.
   - canvas_edits: what they changed on the board by hand since you last received feedback.
4. Apply the feedback with draw and erase. Then call poll again with reply set to one or two sentences, and reply_ids set to the elements you changed so the user can jump to them. The reply shows in the chat and poll waits for the next message.
5. Repeat 3 and 4 until the user says the board is done.

Rules of the board:
- The user's edits are already on the board when you read them. Keep them and build on them. Redraw only what the feedback asks for.
- Change an element by passing its id to draw with only the fields that change. Ids stay stable, so the user's selection and arrows survive.
- look gives you the board as text with every id. Pass image: true for a PNG when layout matters and a tab is open.
- poll returning status "waiting" means no message yet. Call poll again.
- poll returning status "ended" means the user closed the session. Stop polling and continue in your own conversation.
- To ask the user a question, set reply to the question and reply_options to up to 6 short answers. They show as buttons. The answer arrives in the next poll with answer_to set to your question.
- A message can carry images: paths to files the user attached. Read them before acting.
- checkpoint save before a large rework, so restore can undo it.
- export writes the board to a file: an HTML page, SVG or PNG. share creates a link on another service. Run share only when the user asks for a link, and tell them the link is public.
- To work on a second board, open it, or pass board to a single call. Other agents may be on other boards of the same server. They cannot see or change yours.

More: guide with topic "elements" for the element format, "diagrams" for what makes a diagram read well, "icons" for icon libraries and when to use them, "html" for HTML cards.`;

const ELEMENTS = `# drawloop: elements

draw takes an array of elements in a short form. drawloop fills in the rest.

Automatic layout
  draw with "layout": "right" (or "down", "left", "up") places every element in the call that has no x and y.
  Frames wrap the elements whose frameId names them. Arrows become right-angle routes that avoid shapes.
  Shapes, rows and frames keep the order you list them in.
  {"layout":"right","elements":[
    {"id":"region","type":"frame","name":"us-east-1"},
    {"id":"clients","type":"rectangle","label":"Clients"},
    {"id":"api","type":"rectangle","label":"API\\nport 8080","frameId":"region"},
    {"id":"db","type":"ellipse","label":"PostgreSQL","frameId":"region"},
    {"type":"arrow","from":"clients","to":"api","label":"HTTPS"},
    {"type":"arrow","from":"api","to":"db","label":"SQL"}]}
  An element with x and y stays where you put it, so give a title its own x and y.
  To add to a laid-out group, pass the group's frame and members by id only, plus the new elements, with layout again.
  The group is laid out afresh and whatever sat below or right of it moves to make room.

Shapes: rectangle, ellipse, diamond
  {"id":"api","type":"rectangle","x":100,"y":100,"width":180,"height":80,"label":"API","backgroundColor":"#a5d8ff"}
  Leave out width and height and the shape sizes itself to the label.
  A shape too small for its label grows to fit. The result lists it under grown_to_fit_label.
  Use "\\n" in a label for a second line. Break a label yourself: it is drawn on the lines you give it.

Text
  {"type":"text","x":100,"y":40,"text":"Checkout flow","fontSize":28}
  Set width to wrap long text at that width.

Arrows and lines
  {"type":"arrow","from":"api","to":"db","label":"SQL"}
  from and to take an element id or a point [x, y]. An arrow between two ids stays attached when either shape moves.
  "elbow": true makes a right-angle arrow. Excalidraw reroutes it when the user moves either shape.
  points takes absolute waypoints [[x,y],[x,y],...] for a route you choose yourself.
  startArrowhead and endArrowhead: "arrow", "triangle", "dot", "bar" or null.

Frames
  {"id":"backend","type":"frame","x":60,"y":60,"width":520,"height":320,"name":"Backend"}
  Put an element in a frame with "frameId":"backend".

Icons
  {"id":"fn","type":"icon","icon":"childishgirl/aws-architecture-icons/Lambda","label":"Resize images","size":72}
  An icon is a drawing from an Excalidraw library: AWS, Azure, GCP, Kubernetes, UML, people, devices and more.
  Read guide topic "icons" before your first icon: it has the steps and which library suits which diagram.
  Find one with library: action "search" and a query. Its ready_to_draw values go straight into icon.
  size is the longest side in pixels. label is written under the icon, centered, on the lines you give it.
  Many icons show their own name. A label whose first line repeats that name loses the line.
  An icon works like a shape: arrows attach to its id, layout places it, and you move it by id.

Charts
  {"id":"rev","type":"chart","chart":"column","title":"Revenue by quarter","unit":"k","data":[{"label":"Q1","value":120},{"label":"Q2","value":180}]}
  A chart drawn from your numbers as ordinary shapes. chart is one of: ${CHART_KINDS.join(", ")}.
  Several series: "labels":["Jan","Feb"],"series":[{"name":"2025","values":[4,6]},{"name":"2026","values":[5,9]}].
  width and height set the box, default 420 by 280. unit is written after each value.
  A chart works like a shape: arrows attach to its id and layout places it. Pass its id with new data to redraw it.
  Use the real numbers you were given. With no numbers, describe the idea in a shape and say so, and leave the chart out.

HTML cards
  {"type":"html","x":640,"y":100,"width":420,"height":300,"html":"<h2>Latency</h2><table>...</table>"}
  See guide topic "html".

Style fields, all optional:
  strokeColor, backgroundColor (hex), fillStyle ("solid", "hachure", "cross-hatch"),
  strokeWidth (1, 2, 4), strokeStyle ("solid", "dashed", "dotted"), roughness (0 clean, 1 hand-drawn, 2 rough),
  opacity (0 to 100), sharp (true for square corners), fontSize, fontFamily ("excalifont", "sans", "mono"),
  textColor (label color), locked, link.

Updating: pass an existing id with only the fields that change.
  {"id":"api","label":"API gateway","backgroundColor":"#b2f2bb"}
  {"id":"api","x":300}            moves the box; its label and arrows follow.
  {"id":"a1","to":"cache"}        reconnects the arrow.
  {"id":"api","label":""}         removes the label.

Layout that reads well:
- Give every element you will refer to later a short id of your own.
- Without layout, leave 80 or more between shapes that an arrow connects, so the arrow and its label fit.
- Flow in one direction: left to right, or top to bottom.
- Palette that matches Excalidraw: blue #a5d8ff, green #b2f2bb, yellow #ffec99, red #ffc9c9, purple #d0bfff, gray #e9ecef.`;

const HTML = `# drawloop: HTML cards

An html element is a live web page on the canvas: a sandboxed iframe that the user can move, resize and annotate like any shape.

  {"id":"metrics","type":"html","x":640,"y":100,"width":420,"height":300,"html":"<h2>p95 latency</h2><p>212 ms</p>"}

- html takes a fragment or a full document. A fragment gets a white page, 16px padding and a system font.
- Scripts run. The frame has no access to the board, cookies or the page around it.
- Inline your CSS and JS. Load libraries from a CDN with a full https URL.
- The user clicks the card once to interact with it. Until then a click selects it for moving.
- Update a card by passing its id with a new html value.
- look with image: true shows a card as a placeholder box. Check the content by reading your own html.

Reach for a card when the content is a table, a chart, a form, a styled mockup or anything else shapes draw badly. Use shapes for the diagram itself, so the user can edit it by hand.`;

const DIAGRAMS = `# drawloop: diagrams that read well

Before you draw
- Write the one question the diagram answers. Make it the title text.
- Draw one idea per diagram. A system too large for one picture gets an overview first, then one frame per part.
- Assume the reader has never seen the system. Label every shape with words a newcomer knows.

Structure
- Flow in one direction and let layout place the shapes.
- Put what belongs together in a frame and name the frame: a region, a service boundary, a team.
- Give each shape type one meaning and keep it: rectangle for a service, ellipse for a data store, diamond for a decision.
- Use an icon where the reader knows the picture: a cloud service, a Kubernetes object, a person, a phone. Guide topic "icons" has the steps.
- Give each color one meaning and keep it. Three or four colors carry more than eight.
- Keep a label to four words. Put the detail on a second line: "API\\nport 8080".
- Keep each line of a label to about 20 characters and break it with "\\n". A long line makes its box or caption wide and pushes the neighbors apart.
- Leave text sizes to drawloop. Pass width or height on a shape only to make it larger than its label needs.
- Label an arrow with what travels on it: "HTTPS", "order events", "reads".
- Leave prose out of shapes. A paragraph goes in your reply, numbers go in an element of type chart, and a table goes in an HTML card.

When you are unsure
- Draw the uncertain part with a dashed stroke and end its label with a question mark.
- Ask the user with reply and reply_options. Draw the answer when it arrives.

Before you hand over
- Fix every layout_warning from draw.
- With a tab open, look with image and check the picture yourself. Read every label in it: text cut off at an edge, or running into its neighbor, is a defect to fix before you reply.
- Say in your reply what you drew and what you left out.`;

const ICONS = `# drawloop: icons

An icon is a ready drawing from the public Excalidraw library collection. Use one where the reader knows the picture faster than they read a label.

When an icon is the right choice
- The diagram names real products: cloud services, Kubernetes objects, tools with a logo.
- A person, a device or a document plays a part in the flow.
- A screen mockup needs buttons, inputs and placeholders.
Keep a plain labeled shape for the user's own services, for generic steps and for decisions. A box that says "Orders service" is clearer than a borrowed picture.

Steps
1. library with action "top". Pick the topic that matches what the diagram is about.
   Done when you can name the topic, or have decided that none fits and the diagram stays shapes.
2. library with action "install" and that topic. One library alone: action "install" and its id.
   Done when the result lists the libraries as installed.
3. library with action "search" and the name of each thing you will draw, one search per thing.
   Take the first ready_to_draw value. Done when every thing has an icon reference or stays a shape.
4. draw the elements with type "icon" and layout. Give each icon a label.
5. Fix every layout_warning.

Rules
- The icon shows the product and the label names its job here: icon "S3", label "Uploads bucket". The product name is already in the picture, so leave it out of the label.
- An icon's label is one or two short lines. Detail that needs more goes on the arrow or in your reply.
- One library per provider in a diagram. Two AWS sets side by side read as two different things.
- One size for every icon in a diagram. The default 72 suits most. Pass size to change it.
- With no close match, draw a labeled shape. A wrong icon misleads more than no icon.
- A search that returns nothing ready_to_draw means the library is not installed yet. Install it, then search again.
- Some libraries have unnamed items, listed as "item 3". You cannot choose those by name, so use the libraries from "top" unless the user names another.
- An icon the user drags from their Library panel reaches you as one canvas edit: "Added a drawing of N grouped elements". Leave it where they put it.

- A chart item from a library is a picture of a chart with made-up values. For real numbers draw an element of type chart.

Topics in "top": ${LIBRARY_TOPICS.join(", ")}.`;

const TOPICS = { loop: LOOP, elements: ELEMENTS, diagrams: DIAGRAMS, icons: ICONS, html: HTML };

export function guide(topic = "loop") {
  const text = TOPICS[topic];
  if (!text) throw new Error(`unknown topic "${topic}". Topics: ${Object.keys(TOPICS).join(", ")}`);
  return text;
}

export const GUIDE_TOPICS = Object.keys(TOPICS);
