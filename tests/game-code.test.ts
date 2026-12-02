import { describe, expect, it } from 'vitest';
import { codeFilesOf, codeVersionOf, findActionCalls, findDynamicCalls } from '../src/game-code.js';

// Synthetic snippets shaped like the three call styles seen in BGA game clients
// (old ajaxcall + "<action>.html", bgaPerformAction, and the newer
// bga.actions.performAction with JSON-encoded lists). Not copied game code.

const PAGE = (game: string, files: string[]) =>
  `<html><script>var g_gamethemeurl = "https://x.boardgamearena.net/data/themereleases/current/games/${game}/261007-1450/";` +
  files.map((f) => `<script src="https://x.boardgamearena.net/data/themereleases/current/games/${game}/261007-1450/${f}"></script>`).join('') +
  `</script></html>`;

describe('codeVersionOf / codeFilesOf (from the game page)', () => {
  it('reads the version folder of the game\'s client code', () => {
    expect(codeVersionOf(PAGE('heat', ['modules/js/Game.js']), 'heat')).toBe('261007-1450');
    expect(codeVersionOf('<html>no code here</html>', 'heat')).toBeUndefined();
  });

  it('names the code files to read: an ES-module game\'s Game.js, else <game>.js', () => {
    expect(codeFilesOf(PAGE('heat', ['/modules/js/Game.js']), 'heat')).toEqual(['modules/js/Game.js', 'heat.js']);
    expect(codeFilesOf(PAGE('sechsnimmt', []), 'sechsnimmt')).toEqual(['sechsnimmt.js']);
  });

  it('only accepts a plain game name', () => {
    expect(codeVersionOf(PAGE('heat', []), 'he/at')).toBeUndefined();
  });
});

describe('findActionCalls', () => {
  const CODE =
    'onPlan:function(){const e=this.hand.getSelection();' +
    'this.bga.actions.performAction("actPlan",{cardIds:JSON.stringify(e.map(e=>e.id)),gear:this.gear})},' +
    'onPass(){this.bga.actions.performAction("actPassReact")},' +
    'onPick(){this.bgaPerformAction("actCardSelect",{card_id:e[0].id},{checkAction:!1})},' +
    'onBid(){this.ajaxcall(this.gameUrl+"placeAuction.html",{lock:!0,card:a[0].id},this,function(a){})},' +
    'onOld(){this.ajaxcall("/g/g/actOld.html",{lock:true,"quoted":1,nested:{x:1,y:[1,2]},after:2},this)}';

  it('finds an action called with an object and lists its argument keys', () => {
    const [call] = findActionCalls(CODE, 'actPlan');
    expect(call!.args).toEqual([
      { name: 'cardIds', json: true },
      { name: 'gear' },
    ]);
    expect(call!.snippet).toContain('performAction("actPlan"');
  });

  it('an action called with no arguments has none', () => {
    expect(findActionCalls(CODE, 'actPassReact')[0]!.args).toEqual([]);
  });

  it('bgaPerformAction and the old "<action>.html" ajaxcall are found too; lock is the framework\'s, not an argument', () => {
    expect(findActionCalls(CODE, 'actCardSelect')[0]!.args).toEqual([{ name: 'card_id' }]);
    expect(findActionCalls(CODE, 'placeAuction')[0]!.args).toEqual([{ name: 'card' }]);
  });

  it('reads only the top level of the object (quoted keys too), not nested ones', () => {
    expect(findActionCalls(CODE, 'actOld')[0]!.args.map((a) => a.name)).toEqual(['quoted', 'nested', 'after']);
  });

  it('an action the code never names gives no calls; a name inside a longer word does not count', () => {
    expect(findActionCalls(CODE, 'actNope')).toEqual([]);
    expect(findActionCalls(CODE, 'actPass')).toEqual([]);
  });

  it('calls with an argument object come first', () => {
    const code = 'x("moveCar");y.ajaxcall(u+"moveCar.html",{lock:!0,color:c,destination:d},this)';
    expect(findActionCalls(code, 'moveCar').map((c) => c.args.length)).toEqual([2, 0]);
  });

  it('the snippet is bounded by `context` characters either side', () => {
    const [call] = findActionCalls(CODE, 'actCardSelect', 20);
    expect(call!.snippet.length).toBeLessThanOrEqual('"actCardSelect"'.length + 40 + 2);
  });
});

describe('findDynamicCalls (the action name is a variable)', () => {
  it('finds performAction / bgaPerformAction / ajaxcall calls whose name is not a string, with their argument keys', () => {
    const code =
      'onRow(e){const a="takeRow"===s?"actTakeRow":"actRowSelect";this.bgaPerformAction(a,{row_id:r})}' +
      'go(n,d){this.bga.actions.performAction(n,d)}' +
      'fixed(){this.bgaPerformAction("actFixed",{x:1})}';
    const calls = findDynamicCalls(code);
    expect(calls.map((c) => c.args)).toEqual([[{ name: 'row_id' }], []]);
    expect(calls[0]!.snippet).toContain('actTakeRow');
  });
});

describe('findActionCalls: the method a call sits in, and where that method is called', () => {
  const code =
    'react(e,t,a){this.bga.actions.performAction("actReact",{symbol:e,entries:JSON.stringify(t),n:a})}' +
    'onEnter(s){const g=this.keysOf(s);addButton(()=>this.react("cooldown",g,1))}' +
    'pass(){this.bga.actions.performAction("actPassReact")}' +
    'other(){if(x){y()}this.bgaPerformAction("actLoose",{v:1})}';

  it('a call inside a method with parameters names the method and lists its call sites', () => {
    const [c] = findActionCalls(code, 'actReact', 60);
    expect(c!.via).toMatchObject({ method: 'react', params: ['e', 't', 'a'] });
    expect(c!.via!.callers).toHaveLength(1);
    expect(c!.via!.callers[0]).toContain('this.react("cooldown",g,1)');
  });

  it('a method without parameters, or no enclosing method, gives no via', () => {
    expect(findActionCalls(code, 'actPassReact')[0]!.via).toBeUndefined();
    expect(findActionCalls(code, 'actLoose')[0]!.via).toBeUndefined();
  });
});
