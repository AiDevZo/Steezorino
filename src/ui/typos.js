// Clear typing slips only: none of these is a word, a name or slang by itself,
// so fixing them on their own cannot change what someone meant.
const LIST = `teh the|hte the|tehy they|thier their|theri their|taht that|thta that|tihs this|thsi this|waht what|whta what|wehn when|whne when|wich which|whihc which|wiht with|wtih with|witht with
adn and|nad and|yuo you|yoru your|yuor your|jsut just|jstu just|knwo know|konw know|nwo now|hwo how|owrk work|wokr work|woudl would|wuold would|coudl could|cuold could|shoudl should|shuold should
becuase because|becasue because|beacuse because|becouse because|becaus because|bcause because|peopel people|poeple people|peolpe people|realy really|relaly really|reallly really|definately definitely|definitly definitely|definetly definitely|defiantely definitely|probaly probably|probabaly probably|probly probably
alot a lot|aswell as well|incase in case|infact in fact|eachother each other|noone no one|recieve receive|recieved received|beleive believe|belive believe|freind friend|freinds friends|frined friend|wierd weird|seperate separate|untill until|tommorow tomorrow|tomorow tomorrow|tommorrow tomorrow|tonite tonight|occured occurred|happend happened|happpened happened
agian again|agin again|somthing something|somethign something|soemthing something|everythign everything|everthing everything|nothign nothing|anythign anything|togehter together|togather together|diffrent different|differnt different|intresting interesting|interesing interesting|finaly finally|actualy actually|acutally actually|basicly basically|especialy especially|usualy usually|totaly totally|completly completely|imediately immediately|immediatly immediately|excercise exercise|existance existence|experiance experience|enviroment environment|goverment government|gaurd guard|gaurantee guarantee
strem stream|straem stream|streem stream|streamign streaming|chanel channel|channle channel|gmae game|gaem game|palyer player|plaeyr player|palying playing|playign playing|subcribe subscribe|subsribe subscribe|suscribe subscribe|follwo follow|folow follow|vidoe video|viedo video|mesage message|messgae message|moniter monitor|keybord keyboard|controler controller|settigns settings|settigs settings
thansk thanks|thnaks thanks|thakns thanks|welcom welcome|wlecome welcome|congradulations congratulations|sory sorry|sorrry sorry|plese please|plaese please|pelase please|helo hello|hlelo hello|ahve have|hvae have|haev have|liek like|lkie like|amke make|mkae make|tkae take|tkaing taking|giong going|gonig going|comming coming|thign thing|thigns things|frist first|lsat last|allways always|alwasy always|awlays always|someitmes sometimes|sometiems sometimes|awsome awesome|awesoem awesome|amzing amazing|amazign amazing|beautifull beautiful|beatiful beautiful|perfact perfect|lauging laughing|hilarous hilarious
dont don't|doesnt doesn't|didnt didn't|isnt isn't|wasnt wasn't|arent aren't|werent weren't|hasnt hasn't|havent haven't|hadnt hadn't|couldnt couldn't|wouldnt wouldn't|shouldnt shouldn't|thats that's|whats what's|theres there's|heres here's|youre you're|theyre they're|youve you've|theyve they've|weve we've|wouldve would've|couldve could've|shouldve should've|youll you'll|theyll they'll|im I'm|ive I've|i I`;
const FIX = new Map(LIST.split(/[|\n]/).map((x) => [x.slice(0, x.indexOf(' ')), x.slice(x.indexOf(' ') + 1)]).filter(([a, b]) => a !== b));

// The better spelling, or null. Keeps a capital first letter. A word in all
// capitals or with one in the middle is left alone: it may be an emote.
export function fixTypo(word) {
  const good = FIX.get(word.toLowerCase());
  if (!good || word === good) return null;
  if (word === word.toLowerCase()) return good;
  if (word.length > 1 && word.slice(1) === word.slice(1).toLowerCase()) return good[0].toUpperCase() + good.slice(1);
  return null;
}
