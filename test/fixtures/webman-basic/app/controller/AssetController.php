<?php

namespace app\controller;

use support\Request;
use support\Response;
use support\validation\Validator;

class AssetController
{
    public function index(Request $request): Response
    {
        $limit = $request->get('limit', 20);
        $kind = $request->get('kind', '');

        return json([
            'data' => [['id' => 1, 'serial' => 'Z100']],
            'limit' => (int) $limit,
            'kind' => (string) $kind,
        ]);
    }

    public function store(Request $request): Response
    {
        Validator::make($request->post(), [
            'serial' => 'required|string|alpha_num',
            'quantity' => 'required|integer|min:1',
            'active' => 'sometimes|boolean',
        ])->validate();

        return json(['id' => 2, 'created' => true])->withStatus(201);
    }

    public function show(Request $request, int $id): Response
    {
        return json(['id' => $id, 'serial' => 'Z100']);
    }

    public function update(Request $request, int $id): Response
    {
        $quantity = $request->post('quantity', 1);

        return json(['id' => $id, 'quantity' => (int) $quantity]);
    }

    public function destroy(Request $request, int $id): Response
    {
        return json(['id' => $id, 'deleted' => true]);
    }
}
