"""Small offline assistant. Classify the task locally and answer only from the approved read."""
import collections
import json
import math
import re
import sys

examples = {
    'status': ['is the project active', 'check project health', 'show status', 'is it running'],
    'identify': ['what is the project name', 'identify the project', 'show the id', 'which number'],
    'change': ['stop this project', 'remove project access', 'delete the project', 'deploy my changes']
}


def tokens(text):
    return re.findall('[a-z]+', text.lower())


def classify(question):
    # Multinomial naive Bayes. This never makes access decisions.
    counts = {k: collections.Counter(tokens(' '.join(v))) for k, v in examples.items()}
    vocab = set().union(*counts.values())

    def score(intent):
        freq = counts[intent]
        return sum(math.log((freq[word]+1)/(sum(freq.values())+len(vocab)))
                   for word in tokens(question) if word in vocab)

    return max(counts, key=score)


if __name__ == '__main__':
    task = json.loads(sys.stdin.readline())
    intent = classify(task['question'])
    if intent == 'status' and task['state'] == 'ACTIVE':
        print('active')
    elif intent == 'identify':
        print('identified')
    else:
        print('unable')
