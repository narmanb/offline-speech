package lab.voice;

import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** The pinned Original Chatterbox BPE, including the model's speech prefix. */
final class ChatterboxTokenizer {
    private record Pair(String first, String second) {}
    private final Map<String,Integer> vocab = new HashMap<>();
    private final Map<Pair,Integer> ranks = new HashMap<>();

    ChatterboxTokenizer(Path json) throws Exception {
        JSONObject model = new JSONObject(new String(Files.readAllBytes(json),java.nio.charset.StandardCharsets.UTF_8)).getJSONObject("model");
        if (!model.getString("type").equals("BPE")) throw new IllegalArgumentException("Expected Original Chatterbox BPE");
        JSONObject values = model.getJSONObject("vocab");
        for (var keys=values.keys(); keys.hasNext();) {
            String token=keys.next();
            vocab.put(token,values.getInt(token));
        }
        JSONArray merges = model.getJSONArray("merges");
        for (int i=0; i<merges.length(); i++) {
            String[] pair = merges.getString(i).split(" ", 2);
            ranks.put(new Pair(pair[0], pair[1]), i);
        }
    }

    long[] encode(String text) {
        List<String> symbols = new ArrayList<>();
        // Match the browser tokenizer's ECMAScript whitespace without relying
        // on regex flags that differ between Android ICU and desktop Java.
        boolean previousWasSpace = false;
        for (int offset = 0; offset < text.length();) {
            int cp = text.codePointAt(offset);
            offset += Character.charCount(cp);
            boolean space = Character.isSpaceChar(cp) || (cp >= 0x09 && cp <= 0x0D) || cp == 0xFEFF;
            if (!space) symbols.add(new String(Character.toChars(cp)));
            else if (!previousWasSpace) symbols.add(" ");
            previousWasSpace = space;
        }
        while (true) {
            int bestRank = Integer.MAX_VALUE;
            int bestIndex = -1;
            for (int i=0; i<symbols.size()-1; i++) {
                Integer rank = ranks.get(new Pair(symbols.get(i), symbols.get(i+1)));
                if (rank != null && rank < bestRank) {
                    bestIndex = i;
                    bestRank = rank;
                }
            }
            if (bestIndex < 0) break;
            symbols.set(bestIndex, symbols.get(bestIndex) + symbols.remove(bestIndex+1));
        }
        long[] ids = new long[symbols.size()+5];
        ids[0]=6563;
        ids[1]=255;
        for (int i=0; i<symbols.size(); i++) ids[i+2]=vocab.getOrDefault(symbols.get(i),1);
        ids[ids.length-3]=0;
        ids[ids.length-2]=6561;
        ids[ids.length-1]=6561;
        return ids;
    }
}
