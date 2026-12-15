<?php

namespace app\controller;

use think\Request;

class Book
{
    /** List books. */
    public function index(Request $request)
    {
        $page = $request->get('page', 1);
        $search = $request->get('search', '');

        return json([
            'data' => [['id' => 1, 'title' => 'Atlas']],
            'total' => 1,
            'page' => (int) $page,
            'search' => (string) $search,
        ]);
    }

    public function save(Request $request)
    {
        $input = $request->post();
        validate([
            'title' => 'require|string|max:80',
            'copies' => 'require|integer|egt:1',
            'isbn' => 'alphaNum',
        ])->failException(true)->check($input);

        return json(['id' => 2, 'created' => true], 201);
    }

    public function read(int $id)
    {
        return json(['id' => $id, 'title' => 'Atlas']);
    }

    public function update(Request $request, int $id)
    {
        $copies = $request->put('copies', 1);

        return json(['id' => $id, 'copies' => (int) $copies]);
    }

    public function delete(int $id)
    {
        return json(['id' => $id, 'deleted' => true]);
    }

    public function patch(Request $request, int $id)
    {
        $title = $request->patch('title', 'Atlas');

        return json(['id' => $id, 'title' => (string) $title]);
    }
}
