type Read<Q, A> = (questions: Q[]) => Promise<A[]>;

interface Waiting<Q, A> {
  question: Q;
  read: Read<Q, A>;
  resolve: (answer: A) => void;
  reject: (error: unknown) => void;
}

/**
 * Questions of the same kind asked by the same one at about the same time, answered in one read: a page's hundred
 * thumbnails each ask whether their person may see them. Those that come while a read is under way wait for the next
 * one, so every answer is read after its question was asked, never remembered from before. No one waits for company: a
 * question alone is read at once. `who` is everyone and everything `read` answers for: the questions of one `who` are
 * read by the same `read`, whichever of them brought it.
 */
export function together<Q, A>(most = 100) {
  const lines = new Map<string, Waiting<Q, A>[]>();
  const answerNext = async (who: string) => {
    for (let line = lines.get(who); line?.length; line = lines.get(who)) {
      const asked = line.splice(0, most);
      try {
        const answers = (await asked[0]?.read(asked.map((w) => w.question))) ?? [];
        asked.forEach((w, i) => {
          w.resolve(answers[i] as A);
        });
      } catch (error) {
        for (const w of asked) w.reject(error);
      }
    }
    lines.delete(who);
  };
  return (who: string, question: Q, read: Read<Q, A>) =>
    new Promise<A>((resolve, reject) => {
      const waiting = { question, read, resolve, reject };
      const line = lines.get(who);
      if (line) line.push(waiting);
      else {
        lines.set(who, [waiting]);
        setImmediate(() => void answerNext(who));
      }
    });
}
